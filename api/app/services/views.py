"""Saved views: owners read and write their own; everyone reads shared ones."""

from __future__ import annotations

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import AppError, forbidden
from app.models.customization import SavedView
from app.schemas.crm import ViewCreateIn, ViewOut, ViewPatchIn
from app.services import audit

VIEW_FIELDS = ("entity_type", "name", "filters_json", "columns_json", "sort_json", "is_shared")


def to_out(view: SavedView, ctx: Ctx) -> ViewOut:
    out = ViewOut.model_validate(view)
    out.is_owner = view.owner_user_id == ctx.user_id
    return out


def _get_visible(session: Session, ctx: Ctx, view_id: str) -> SavedView:
    view = session.get(SavedView, view_id)
    if view is None or (view.owner_user_id != ctx.user_id and not view.is_shared):
        raise AppError("not_found", "العرض غير موجود", 404, {"id": view_id})
    return view


def _get_writable(session: Session, ctx: Ctx, view_id: str) -> SavedView:
    view = _get_visible(session, ctx, view_id)
    if view.owner_user_id != ctx.user_id and not ctx.is_admin:
        raise forbidden("لا يمكن تعديل عرض يملكه مستخدم آخر")
    return view


def list_views(session: Session, ctx: Ctx, entity_type: str | None = None) -> list[SavedView]:
    stmt = select(SavedView).where(or_(SavedView.owner_user_id == ctx.user_id, SavedView.is_shared.is_(True)))
    if entity_type:
        stmt = stmt.where(SavedView.entity_type == entity_type)
    return list(session.scalars(stmt.order_by(SavedView.entity_type, SavedView.name)))


def get_view(session: Session, ctx: Ctx, view_id: str) -> SavedView:
    return _get_visible(session, ctx, view_id)


def create_view(session: Session, ctx: Ctx, data: ViewCreateIn) -> SavedView:
    view = SavedView(
        entity_type=data.entity_type.value,
        name=data.name,
        filters_json=data.filters_json,
        columns_json=data.columns_json,
        sort_json=data.sort_json,
        is_shared=data.is_shared,
        owner_user_id=ctx.user_id,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(view)
    session.flush()
    audit.record_ctx(
        session, ctx, "view.create", "saved_view", view.id, None, audit.snapshot(view, VIEW_FIELDS)
    )
    return view


def update_view(session: Session, ctx: Ctx, view_id: str, data: ViewPatchIn) -> SavedView:
    view = _get_writable(session, ctx, view_id)
    before = audit.snapshot(view, VIEW_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    for key in ("name", "filters_json", "columns_json", "sort_json", "is_shared"):
        if key in changes and (changes[key] is not None or key == "sort_json"):
            setattr(view, key, changes[key])
    view.updated_by = ctx.user_id
    audit.record_change(
        session, ctx, "view.update", "saved_view", view.id, before, audit.snapshot(view, VIEW_FIELDS)
    )
    return view


def delete_view(session: Session, ctx: Ctx, view_id: str) -> None:
    view = _get_writable(session, ctx, view_id)
    audit.record_ctx(
        session, ctx, "view.delete", "saved_view", view.id, audit.snapshot(view, VIEW_FIELDS), None
    )
    session.delete(view)
