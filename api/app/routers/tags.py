"""Tags and bulk tag assignment."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import Response

from app.core.deps import DB, CurrentUser, Paging, RequestCtx
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.crm import TagAssignIn, TagAssignOut, TagCreateIn, TagOut, TagPatchIn
from app.services import tags
from app.services.common import page_list

router = APIRouter(prefix="/tags", tags=["tags"], responses=ERROR_RESPONSES)


def _out(tag) -> TagOut:
    return TagOut(id=tag.id, name=tag.name, color=tag.color, created_at=tag.created_at)


TAG_SORTS = {
    "name": lambda t: t.name,
    "created_at": lambda t: t.created_at,
    "usage_count": lambda t: t.usage_count,
}


@router.get("", response_model=Page[TagOut])
def list_tags(db: DB, user: CurrentUser, paging: Paging) -> Page[TagOut]:
    items, total = page_list(
        tags.list_tags(db), paging.page, paging.page_size, paging.sort, TAG_SORTS, "name"
    )
    return Page[TagOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.post("", response_model=TagOut, status_code=201)
def create_tag(body: TagCreateIn, db: DB, ctx: RequestCtx) -> TagOut:
    tag = tags.create_tag(db, ctx, body)
    db.commit()
    return _out(tag)


@router.post("/assign", response_model=TagAssignOut)
def assign(body: TagAssignIn, db: DB, ctx: RequestCtx) -> TagAssignOut:
    count = tags.assign(db, ctx, body.entity_type.value, body.entity_ids, body.tag_ids)
    db.commit()
    return TagAssignOut(count=count)


@router.post("/unassign", response_model=TagAssignOut)
def unassign(body: TagAssignIn, db: DB, ctx: RequestCtx) -> TagAssignOut:
    count = tags.unassign(db, ctx, body.entity_type.value, body.entity_ids, body.tag_ids)
    db.commit()
    return TagAssignOut(count=count)


@router.patch("/{tag_id}", response_model=TagOut)
def update_tag(tag_id: str, body: TagPatchIn, db: DB, ctx: RequestCtx) -> TagOut:
    tag = tags.update_tag(db, ctx, tag_id, body)
    db.commit()
    return _out(tag)


@router.delete("/{tag_id}", status_code=204, response_class=Response)
def delete_tag(tag_id: str, db: DB, ctx: RequestCtx) -> Response:
    tags.delete_tag(db, ctx, tag_id)
    db.commit()
    return Response(status_code=204)
