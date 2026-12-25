"""Settings registry: key -> default + validator, seeded on first start (SPEC section 11).

Later packages add keys with ``register_setting("my_key", default, validator)``; missing keys are inserted
with their defaults at the next startup (existing values are never overwritten). ``validator`` is a pydantic
model class (dict values, merged over the current value) or a callable ``value -> value`` raising ValueError.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.ws import hub
from app.models.system import Setting
from app.schemas.settings import (
    DEFAULT_OPT_OUT_KEYWORDS,
    DEFAULT_OPT_OUT_PHRASES,
    OPT_OUT_PHRASE_UPGRADES,
    AiSettings,
    BackupSettings,
    Brand,
    BusinessHours,
    SendingPolicy,
    validate_bool,
    validate_keywords,
    validate_phrases,
)
from app.services import audit

Validator = type[BaseModel] | Callable[[Any], Any]


@dataclass
class SettingSpec:
    key: str
    default: Any
    validator: Validator
    label_ar: str = ""


REGISTRY: dict[str, SettingSpec] = {}


def register_setting(key: str, default: Any, validator: Validator, label_ar: str = "") -> SettingSpec:
    spec = SettingSpec(key, default, validator, label_ar)
    REGISTRY[key] = spec
    return spec


register_setting("business_hours", BusinessHours().model_dump(), BusinessHours, "ساعات العمل")
register_setting("sending_policy", SendingPolicy().model_dump(), SendingPolicy, "سياسة الإرسال")
register_setting(
    "opt_out_keywords", list(DEFAULT_OPT_OUT_KEYWORDS), validate_keywords, "كلمات إلغاء الاشتراك"
)
register_setting(
    "opt_out_phrases", list(DEFAULT_OPT_OUT_PHRASES), validate_phrases, "عبارات إلغاء الاشتراك الصريحة"
)
register_setting("ai", AiSettings().model_dump(), AiSettings, "الذكاء الاصطناعي")
register_setting("backup", BackupSettings().model_dump(), BackupSettings, "النسخ الاحتياطي")
register_setting("lan_enabled", False, validate_bool, "الوصول من الشبكة المحلية")
register_setting("brand", Brand().model_dump(), Brand, "الهوية")


def validate_value(key: str, value: Any, current: Any = None) -> Any:
    spec = REGISTRY.get(key)
    if spec is None:
        raise AppError("unknown_setting", "إعداد غير معروف", 404, {"key": key})
    validator = spec.validator
    try:
        if isinstance(validator, type) and issubclass(validator, BaseModel):
            if not isinstance(value, dict):
                raise AppError("validation", "بيانات غير صالحة", 422, [{"msg": "value must be an object"}])
            base = current if isinstance(current, dict) else {}
            return validator.model_validate({**base, **value}).model_dump(mode="json")
        return validator(value)
    except ValidationError as exc:
        errors = [
            {"loc": list(e.get("loc", ())), "msg": e.get("msg"), "type": e.get("type")} for e in exc.errors()
        ]
        raise AppError("validation", "بيانات غير صالحة", 422, errors) from exc
    except ValueError as exc:
        raise AppError("validation", "بيانات غير صالحة", 422, [{"msg": str(exc)}]) from exc


def seed_defaults(session: Session, model_name: str | None = None) -> list[str]:
    """Insert missing keys with their defaults (``ai.model`` follows ``CRM_MODEL`` on first start)."""

    existing = set(session.scalars(select(Setting.key)))
    added = []
    for key, spec in REGISTRY.items():
        if key not in existing:
            value = spec.default
            if key == "ai" and model_name and isinstance(value, dict):
                value = {**value, "model": model_name}
            session.add(Setting(key=key, value_json=value))
            added.append(key)
    return added


# Bookkeeping rows (keys starting with «_») are internal: not listed by ``GET /api/settings``.
UPGRADES_KEY = "_defaults_upgrades"


def upgrade_defaults(session: Session) -> list[str]:
    """Merge default values added by a later release into an installed list setting, once per upgrade id
    (``opt_out_phrases``: ``schemas.settings.OPT_OUT_PHRASE_UPGRADES``). Values an admin added stay; a phrase
    an admin removed after an upgrade was applied is not added back. Returns the upgrade ids applied."""

    marker = session.scalar(select(Setting).where(Setting.key == UPGRADES_KEY))
    done: dict[str, list[str]] = dict(marker.value_json or {}) if marker is not None else {}
    applied_now: list[str] = []
    row = session.scalar(select(Setting).where(Setting.key == "opt_out_phrases"))
    seen = list(done.get("opt_out_phrases") or [])
    for upgrade_id, phrases in OPT_OUT_PHRASE_UPGRADES.items():
        if upgrade_id in seen:
            continue
        if row is not None and isinstance(row.value_json, list):
            current = [str(v) for v in row.value_json]
            merged = current + [p for p in phrases if p not in current]
            if merged != current:
                row.value_json = merged
        seen.append(upgrade_id)
        applied_now.append(upgrade_id)
    if applied_now:
        done["opt_out_phrases"] = seen
        if marker is None:
            session.add(Setting(key=UPGRADES_KEY, value_json=done))
        else:
            marker.value_json = done
    return applied_now


def all_settings(session: Session) -> dict[str, Any]:
    values = {key: spec.default for key, spec in REGISTRY.items()}
    for row in session.scalars(select(Setting)):
        if row.key.startswith("_"):
            continue
        values[row.key] = row.value_json
    return values


def get_setting(session: Session, key: str) -> Any:
    row = session.scalar(select(Setting).where(Setting.key == key))
    if row is not None:
        return row.value_json
    spec = REGISTRY.get(key)
    return spec.default if spec else None


def set_setting(session: Session, ctx: Ctx | None, key: str, value: Any) -> Any:
    row = session.scalar(select(Setting).where(Setting.key == key))
    current = row.value_json if row is not None else (REGISTRY[key].default if key in REGISTRY else None)
    validated = validate_value(key, value, current)
    if row is None:
        row = Setting(key=key, value_json=validated, created_by=ctx.user_id if ctx else None)
        session.add(row)
        session.flush()
    else:
        row.value_json = validated
    if ctx:
        row.updated_by = ctx.user_id
    audit.record_change(
        session, ctx, "setting.update", "setting", row.id, {"value": current}, {"value": validated}
    )
    hub.publish_after_commit(session, "settings.updated", {"key": key, "value": validated})
    return validated
