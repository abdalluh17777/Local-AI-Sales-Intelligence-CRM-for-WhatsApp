"""Tags and their polymorphic assignment to companies, contacts and deals."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable

from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import AppError, conflict
from app.core.normalize import normalize_arabic
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.customization import EntityTag, Tag
from app.models.deals import Deal
from app.schemas.crm import TagBrief, TagCreateIn, TagOut, TagPatchIn
from app.services import audit
from app.services.common import get_or_404

ENTITY_MODELS = {"company": Company, "contact": Contact, "deal": Deal}


def tags_for(session: Session, entity_type: str, entity_ids: Iterable[str]) -> dict[str, list[TagBrief]]:
    ids = list(entity_ids)
    out: dict[str, list[TagBrief]] = defaultdict(list)
    if not ids:
        return out
    rows = session.execute(
        select(EntityTag.entity_id, Tag)
        .join(Tag, Tag.id == EntityTag.tag_id)
        .where(EntityTag.entity_type == entity_type, EntityTag.entity_id.in_(ids))
        .order_by(Tag.name)
    )
    for entity_id, tag in rows:
        out[entity_id].append(TagBrief.model_validate(tag))
    return out


def _name_taken(session: Session, name: str, exclude_id: str | None = None) -> bool:
    key = normalize_arabic(name)
    for tag in session.scalars(select(Tag)):
        if tag.id != exclude_id and normalize_arabic(tag.name) == key:
            return True
    return False


def list_tags(session: Session) -> list[TagOut]:
    counts = dict(
        session.execute(select(EntityTag.tag_id, func.count(EntityTag.id)).group_by(EntityTag.tag_id)).all()
    )
    return [
        TagOut(
            id=t.id, name=t.name, color=t.color, usage_count=int(counts.get(t.id, 0)), created_at=t.created_at
        )
        for t in session.scalars(select(Tag).order_by(Tag.name))
    ]


def create_tag(session: Session, ctx: Ctx, data: TagCreateIn) -> Tag:
    if _name_taken(session, data.name):
        raise conflict("duplicate_tag", "يوجد وسم بهذا الاسم", {"name": data.name})
    tag = Tag(name=data.name, color=data.color, created_by=ctx.user_id, updated_by=ctx.user_id)
    session.add(tag)
    session.flush()
    audit.record_ctx(session, ctx, "tag.create", "tag", tag.id, None, {"name": tag.name, "color": tag.color})
    return tag


def update_tag(session: Session, ctx: Ctx, tag_id: str, data: TagPatchIn) -> Tag:
    tag = get_or_404(session, Tag, tag_id, "الوسم")
    before = audit.snapshot(tag, ("name", "color"))
    changes = data.model_dump(exclude_unset=True)
    if changes.get("name"):
        if _name_taken(session, changes["name"], exclude_id=tag.id):
            raise conflict("duplicate_tag", "يوجد وسم بهذا الاسم", {"name": changes["name"]})
        tag.name = changes["name"]
    if "color" in changes:
        tag.color = changes["color"]
    tag.updated_by = ctx.user_id
    audit.record_change(
        session, ctx, "tag.update", "tag", tag.id, before, audit.snapshot(tag, ("name", "color"))
    )
    return tag


def delete_tag(session: Session, ctx: Ctx, tag_id: str) -> None:
    tag = get_or_404(session, Tag, tag_id, "الوسم")
    session.execute(delete(EntityTag).where(EntityTag.tag_id == tag.id))
    audit.record_ctx(session, ctx, "tag.delete", "tag", tag.id, {"name": tag.name}, None)
    session.delete(tag)


def _check_entities(session: Session, entity_type: str, entity_ids: list[str]) -> None:
    model = ENTITY_MODELS[entity_type]
    found = set(session.scalars(select(model.id).where(model.id.in_(entity_ids))))
    missing = [i for i in entity_ids if i not in found]
    if missing:
        raise AppError("not_found", "بعض السجلات غير موجودة", 404, {"missing": missing[:50]})


def _check_tags(session: Session, tag_ids: list[str]) -> None:
    found = set(session.scalars(select(Tag.id).where(Tag.id.in_(tag_ids))))
    missing = [i for i in tag_ids if i not in found]
    if missing:
        raise AppError("not_found", "بعض الوسوم غير موجودة", 404, {"missing": missing})


def assign(session: Session, ctx: Ctx, entity_type: str, entity_ids: list[str], tag_ids: list[str]) -> int:
    entity_ids, tag_ids = list(dict.fromkeys(entity_ids)), list(dict.fromkeys(tag_ids))
    _check_entities(session, entity_type, entity_ids)
    _check_tags(session, tag_ids)
    existing = set(
        session.execute(
            select(EntityTag.entity_id, EntityTag.tag_id).where(
                EntityTag.entity_type == entity_type,
                EntityTag.entity_id.in_(entity_ids),
                EntityTag.tag_id.in_(tag_ids),
            )
        ).all()
    )
    added: dict[str, list[str]] = defaultdict(list)
    for entity_id in entity_ids:
        for tag_id in tag_ids:
            if (entity_id, tag_id) not in existing:
                session.add(
                    EntityTag(
                        entity_type=entity_type,
                        entity_id=entity_id,
                        tag_id=tag_id,
                        created_by=ctx.user_id,
                        updated_by=ctx.user_id,
                    )
                )
                added[entity_id].append(tag_id)
    for entity_id, ids in added.items():
        audit.record_ctx(session, ctx, "tags.assign", entity_type, entity_id, None, {"tag_ids": ids})
    return sum(len(v) for v in added.values())


def unassign(session: Session, ctx: Ctx, entity_type: str, entity_ids: list[str], tag_ids: list[str]) -> int:
    rows = list(
        session.scalars(
            select(EntityTag).where(
                EntityTag.entity_type == entity_type,
                EntityTag.entity_id.in_(entity_ids),
                EntityTag.tag_id.in_(tag_ids),
            )
        )
    )
    removed: dict[str, list[str]] = defaultdict(list)
    for row in rows:
        removed[row.entity_id].append(row.tag_id)
        session.delete(row)
    for entity_id, ids in removed.items():
        audit.record_ctx(session, ctx, "tags.unassign", entity_type, entity_id, {"tag_ids": ids}, None)
    return len(rows)


def set_entity_tags(session: Session, ctx: Ctx, entity_type: str, entity_id: str, tag_ids: list[str]) -> None:
    if tag_ids:
        assign(session, ctx, entity_type, [entity_id], tag_ids)


def remove_entity(session: Session, entity_type: str, entity_id: str) -> None:
    session.execute(
        delete(EntityTag).where(EntityTag.entity_type == entity_type, EntityTag.entity_id == entity_id)
    )


def resolve_tag_filter(session: Session, values: list[str]) -> list[str]:
    """Tag filter values may be ids or names; returns matching tag ids."""

    if not values:
        return []
    return list(session.scalars(select(Tag.id).where(or_(Tag.id.in_(values), Tag.name.in_(values)))))
