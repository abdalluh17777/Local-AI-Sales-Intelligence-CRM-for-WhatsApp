"""Saved views (grid filters/columns/sort). Non-owners can read shared views only."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import Response

from app.core.deps import DB, Paging, RequestCtx
from app.models.enums import ViewEntityType
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.crm import ViewCreateIn, ViewOut, ViewPatchIn
from app.services import views
from app.services.common import page_list

router = APIRouter(prefix="/views", tags=["views"], responses=ERROR_RESPONSES)


VIEW_SORTS = {
    "entity_type": lambda v: v.entity_type,
    "name": lambda v: v.name,
    "created_at": lambda v: v.created_at,
    "updated_at": lambda v: v.updated_at,
}


@router.get("", response_model=Page[ViewOut])
def list_views(
    db: DB, ctx: RequestCtx, paging: Paging, entity_type: ViewEntityType | None = None
) -> Page[ViewOut]:
    rows = views.list_views(db, ctx, entity_type.value if entity_type else None)
    items, total = page_list(
        [views.to_out(v, ctx) for v in rows],
        paging.page,
        paging.page_size,
        paging.sort,
        VIEW_SORTS,
        "entity_type,name",
    )
    return Page[ViewOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.post("", response_model=ViewOut, status_code=201)
def create_view(body: ViewCreateIn, db: DB, ctx: RequestCtx) -> ViewOut:
    view = views.create_view(db, ctx, body)
    db.commit()
    return views.to_out(view, ctx)


@router.get("/{view_id}", response_model=ViewOut)
def get_view(view_id: str, db: DB, ctx: RequestCtx) -> ViewOut:
    return views.to_out(views.get_view(db, ctx, view_id), ctx)


@router.patch("/{view_id}", response_model=ViewOut)
def update_view(view_id: str, body: ViewPatchIn, db: DB, ctx: RequestCtx) -> ViewOut:
    view = views.update_view(db, ctx, view_id, body)
    db.commit()
    return views.to_out(view, ctx)


@router.delete("/{view_id}", status_code=204, response_class=Response)
def delete_view(view_id: str, db: DB, ctx: RequestCtx) -> Response:
    views.delete_view(db, ctx, view_id)
    db.commit()
    return Response(status_code=204)
