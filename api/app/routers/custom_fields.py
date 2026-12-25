"""Custom field definitions (admin writes) and per-entity values (any user)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from fastapi.responses import Response

from app.core.deps import DB, AdminCtx, CurrentUser, Paging, RequestCtx
from app.core.errors import AppError
from app.models.enums import EntityType
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.crm import CustomFieldCreateIn, CustomFieldOut, CustomFieldPatchIn
from app.services import custom_fields
from app.services.common import page_list
from app.services.tags import ENTITY_MODELS

router = APIRouter(tags=["custom-fields"], responses=ERROR_RESPONSES)

ENTITY_PATHS = {"companies": "company", "contacts": "contact", "deals": "deal"}


FIELD_SORTS = {
    "entity_type": lambda f: f.entity_type,
    "order": lambda f: f.order,
    "key": lambda f: f.key,
    "label_ar": lambda f: f.label_ar,
    "created_at": lambda f: f.created_at,
}


@router.get("/custom-fields", response_model=Page[CustomFieldOut])
def list_fields(
    db: DB, user: CurrentUser, paging: Paging, entity_type: EntityType | None = None
) -> Page[CustomFieldOut]:
    rows = custom_fields.list_fields(db, entity_type.value if entity_type else None)
    items, total = page_list(
        [CustomFieldOut.model_validate(f) for f in rows],
        paging.page,
        paging.page_size,
        paging.sort,
        FIELD_SORTS,
        "entity_type,order,created_at",
    )
    return Page[CustomFieldOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.post("/custom-fields", response_model=CustomFieldOut, status_code=201)
def create_field(body: CustomFieldCreateIn, db: DB, ctx: AdminCtx) -> CustomFieldOut:
    field = custom_fields.create_field(db, ctx, body)
    db.commit()
    return CustomFieldOut.model_validate(field)


@router.patch("/custom-fields/{field_id}", response_model=CustomFieldOut)
def update_field(field_id: str, body: CustomFieldPatchIn, db: DB, ctx: AdminCtx) -> CustomFieldOut:
    field = custom_fields.update_field(db, ctx, field_id, body)
    db.commit()
    return CustomFieldOut.model_validate(field)


@router.delete("/custom-fields/{field_id}", status_code=204, response_class=Response)
def delete_field(field_id: str, db: DB, ctx: AdminCtx) -> Response:
    custom_fields.delete_field(db, ctx, field_id)
    db.commit()
    return Response(status_code=204)


def _check_entity(db: DB, entity_type: str, entity_id: str) -> None:
    if db.get(ENTITY_MODELS[entity_type], entity_id) is None:
        raise AppError("not_found", "السجل غير موجود", 404, {"id": entity_id})


def _make_routes(path: str, entity_type: str) -> None:
    @router.get(
        f"/{path}/{{entity_id}}/custom-values",
        response_model=dict[str, Any],
        name=f"get_{entity_type}_custom_values",
        tags=[path],
    )
    def get_values(entity_id: str, db: DB, user: CurrentUser) -> dict[str, Any]:
        _check_entity(db, entity_type, entity_id)
        return custom_fields.values_for(db, entity_type, entity_id)

    @router.put(
        f"/{path}/{{entity_id}}/custom-values",
        response_model=dict[str, Any],
        name=f"put_{entity_type}_custom_values",
        tags=[path],
    )
    def put_values(entity_id: str, body: dict[str, Any], db: DB, ctx: RequestCtx) -> dict[str, Any]:
        """Body ``{key: value}``; values are validated by field type, ``null`` clears a value."""

        _check_entity(db, entity_type, entity_id)
        values = custom_fields.set_values(db, ctx, entity_type, entity_id, body)
        db.commit()
        return values


for _path, _entity in ENTITY_PATHS.items():
    _make_routes(_path, _entity)
