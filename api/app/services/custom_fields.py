"""Custom field definitions and typed values for companies, contacts and deals."""

from __future__ import annotations

from datetime import date
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import AppError, conflict
from app.core.normalize import normalize_url
from app.models.customization import CustomField, CustomFieldValue
from app.schemas.crm import CustomFieldCreateIn, CustomFieldPatchIn
from app.services import audit
from app.services.common import get_or_404

FIELD_FIELDS = ("entity_type", "key", "label_ar", "type", "options", "is_required", "order")
TEXT_MAX = 5000


def list_fields(session: Session, entity_type: str | None = None) -> list[CustomField]:
    stmt = select(CustomField).order_by(CustomField.entity_type, CustomField.order, CustomField.created_at)
    if entity_type:
        stmt = stmt.where(CustomField.entity_type == entity_type)
    return list(session.scalars(stmt))


def _clean_options(type_: str, options: list[str] | None) -> list[str] | None:
    if type_ not in ("select", "multiselect"):
        return None
    cleaned = list(dict.fromkeys(o.strip() for o in (options or []) if o and o.strip()))
    if not cleaned:
        raise AppError("options_required", "حقل الاختيار يحتاج إلى خيارات", 422)
    return cleaned


def create_field(session: Session, ctx: Ctx, data: CustomFieldCreateIn) -> CustomField:
    exists = session.scalar(
        select(CustomField).where(
            CustomField.entity_type == data.entity_type.value, CustomField.key == data.key
        )
    )
    if exists:
        raise conflict("duplicate_field", "يوجد حقل بهذا المفتاح", {"key": data.key})
    field = CustomField(
        entity_type=data.entity_type.value,
        key=data.key,
        label_ar=data.label_ar,
        type=data.type.value,
        options=_clean_options(data.type.value, data.options),
        is_required=data.is_required,
        order=data.order,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(field)
    session.flush()
    audit.record_ctx(
        session,
        ctx,
        "custom_field.create",
        "custom_field",
        field.id,
        None,
        audit.snapshot(field, FIELD_FIELDS),
    )
    return field


def update_field(session: Session, ctx: Ctx, field_id: str, data: CustomFieldPatchIn) -> CustomField:
    field = get_or_404(session, CustomField, field_id, "الحقل")
    before = audit.snapshot(field, FIELD_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    if changes.get("label_ar"):
        field.label_ar = changes["label_ar"]
    if "options" in changes:
        field.options = _clean_options(field.type, changes["options"])
    if changes.get("is_required") is not None:
        field.is_required = changes["is_required"]
    if changes.get("order") is not None:
        field.order = changes["order"]
    field.updated_by = ctx.user_id
    audit.record_change(
        session,
        ctx,
        "custom_field.update",
        "custom_field",
        field.id,
        before,
        audit.snapshot(field, FIELD_FIELDS),
    )
    return field


def delete_field(session: Session, ctx: Ctx, field_id: str) -> None:
    field = get_or_404(session, CustomField, field_id, "الحقل")
    session.execute(delete(CustomFieldValue).where(CustomFieldValue.field_id == field.id))
    audit.record_ctx(
        session,
        ctx,
        "custom_field.delete",
        "custom_field",
        field.id,
        audit.snapshot(field, FIELD_FIELDS),
        None,
    )
    session.delete(field)


def coerce_value(field: CustomField, value: Any) -> Any:
    """Validate ``value`` for ``field.type``; raises ValueError with an English reason."""

    t = field.type
    if t == "text":
        if not isinstance(value, str):
            raise ValueError("expected text")
        if len(value) > TEXT_MAX:
            raise ValueError("text too long")
        return value.strip()
    if t == "number":
        if isinstance(value, bool):
            raise ValueError("expected a number")
        if isinstance(value, (int, float)):
            return value
        if isinstance(value, str):
            try:
                number = float(value.strip())
            except ValueError as exc:
                raise ValueError("expected a number") from exc
            return int(number) if number.is_integer() else number
        raise ValueError("expected a number")
    if t == "date":
        if not isinstance(value, str):
            raise ValueError("expected a date YYYY-MM-DD")
        try:
            return date.fromisoformat(value.strip()[:10]).isoformat()
        except ValueError as exc:
            raise ValueError("expected a date YYYY-MM-DD") from exc
    if t == "select":
        if not isinstance(value, str) or value not in (field.options or []):
            raise ValueError("value is not one of the options")
        return value
    if t == "multiselect":
        if not isinstance(value, list) or any(not isinstance(v, str) for v in value):
            raise ValueError("expected a list of options")
        bad = [v for v in value if v not in (field.options or [])]
        if bad:
            raise ValueError(f"not in options: {bad}")
        return list(dict.fromkeys(value))
    if t == "bool":
        if not isinstance(value, bool):
            raise ValueError("expected true or false")
        return value
    if t == "url":
        url = normalize_url(value) if isinstance(value, str) else None
        if not url:
            raise ValueError("expected an http(s) URL")
        return url
    raise ValueError(f"unknown field type {t}")


def values_for(session: Session, entity_type: str, entity_id: str) -> dict[str, Any]:
    rows = session.execute(
        select(CustomField.key, CustomFieldValue.value_json)
        .join(CustomField, CustomField.id == CustomFieldValue.field_id)
        .where(CustomFieldValue.entity_type == entity_type, CustomFieldValue.entity_id == entity_id)
        .order_by(CustomField.order, CustomField.key)
    )
    return {key: value for key, value in rows}


def set_values(session: Session, ctx: Ctx, entity_type: str, entity_id: str, values: dict[str, Any]) -> dict:
    fields = {f.key: f for f in list_fields(session, entity_type)}
    errors = []
    for key in values:
        if key not in fields:
            errors.append({"key": key, "msg": "unknown field"})
    if errors:
        raise AppError("unknown_field", "حقل مخصص غير معروف", 422, errors)
    coerced: dict[str, Any] = {}
    for key, value in values.items():
        field = fields[key]
        if value is None or (isinstance(value, str) and not value.strip() and field.type != "text"):
            if field.is_required:
                errors.append({"key": key, "msg": "required"})
            coerced[key] = None
            continue
        try:
            coerced[key] = coerce_value(field, value)
        except ValueError as exc:
            errors.append({"key": key, "msg": str(exc)})
    if errors:
        raise AppError("validation", "بيانات غير صالحة", 422, errors)
    before = values_for(session, entity_type, entity_id)
    existing = {
        row.field_id: row
        for row in session.scalars(
            select(CustomFieldValue).where(
                CustomFieldValue.entity_type == entity_type, CustomFieldValue.entity_id == entity_id
            )
        )
    }
    for key, value in coerced.items():
        field = fields[key]
        row = existing.get(field.id)
        if value is None:
            if row is not None:
                session.delete(row)
            continue
        if row is None:
            session.add(
                CustomFieldValue(
                    field_id=field.id,
                    entity_type=entity_type,
                    entity_id=entity_id,
                    value_json=value,
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
            )
        else:
            row.value_json = value
            row.updated_by = ctx.user_id
    session.flush()
    after = values_for(session, entity_type, entity_id)
    audit.record_change(session, ctx, "custom_values.update", entity_type, entity_id, before, after)
    return after


def remove_entity(session: Session, entity_type: str, entity_id: str) -> None:
    session.execute(
        delete(CustomFieldValue).where(
            CustomFieldValue.entity_type == entity_type, CustomFieldValue.entity_id == entity_id
        )
    )
