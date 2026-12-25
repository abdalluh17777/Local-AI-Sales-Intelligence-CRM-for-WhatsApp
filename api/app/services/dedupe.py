"""Duplicate candidates, company merge (relations re-pointed) and bulk actions on companies."""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from sqlalchemy import Table, select, update
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.normalize import (
    normalize_company_name,
    normalize_phone,
    normalize_url_domain,
    split_multi_phone,
)
from app.core.time import now_utc
from app.core.ws import hub
from app.db import fts
from app.db.base import Base
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.customization import CustomFieldValue, EntityTag, Tag
from app.models.enums import LifecycleStage
from app.models.identity import User
from app.models.timeline import Attachment, Note
from app.schemas.crm import TagCreateIn
from app.schemas.imports import (
    BulkIn,
    BulkOut,
    DuplicateCompany,
    DuplicateGroup,
    DuplicatesOut,
    MergeIn,
    MergeOut,
)
from app.services import audit, tags
from app.services import companies as companies_service
from app.services.imports import normalize_license

MERGEABLE_FIELDS = (
    "name",
    "legal_name",
    "type",
    "city",
    "region",
    "website",
    "linkedin",
    "general_phone",
    "general_email",
    "lifecycle_stage",
    "audit_class",
    "fit_score",
    "targeting_decision",
    "owner_user_id",
    "source",
    "notes_summary",
)
POLYMORPHIC = (Note, Attachment)


# --------------------------------------------------------------------------------------------------------
# Candidates
# --------------------------------------------------------------------------------------------------------
def find_duplicates(session: Session, include_archived: bool = False) -> DuplicatesOut:
    stmt = select(Company)
    if not include_archived:
        stmt = stmt.where(Company.is_archived.is_(False))
    rows = list(session.scalars(stmt))
    by_id = {c.id: c for c in rows}
    keys: dict[tuple[str, str], set[str]] = defaultdict(set)
    for c in rows:
        research = c.research_json or {}
        if research.get("merged_into"):
            continue
        if c.name_normalized:
            keys[("name", c.name_normalized)].add(c.id)
        lic = normalize_license(research.get("license_no"))
        if lic:
            keys[("license", lic)].add(c.id)
        domain = normalize_url_domain(c.website)
        if domain:
            keys[("domain", domain)].add(c.id)
        for piece in split_multi_phone(c.general_phone):
            e164 = normalize_phone(piece)
            if e164:
                keys[("phone", e164)].add(c.id)
    channel_rows = session.execute(
        select(Contact.company_id, ContactChannel.value_e164)
        .join(ContactChannel, ContactChannel.contact_id == Contact.id)
        .where(Contact.company_id.in_(list(by_id)), ContactChannel.value_e164.is_not(None))
    )
    for company_id, e164 in channel_rows:
        keys[("phone", e164)].add(company_id)
    groups: dict[frozenset[str], dict[str, list[str]]] = {}
    for (reason, key), ids in keys.items():
        ids = {i for i in ids if i in by_id and not (by_id[i].research_json or {}).get("merged_into")}
        if len(ids) < 2:
            continue
        entry = groups.setdefault(frozenset(ids), {"reasons": [], "keys": []})
        if reason not in entry["reasons"]:
            entry["reasons"].append(reason)
        entry["keys"].append(key)
    out = []
    for ids, entry in groups.items():
        members = sorted((by_id[i] for i in ids), key=lambda c: (c.created_at, c.id))
        out.append(
            DuplicateGroup(
                reasons=sorted(entry["reasons"], key=["license", "phone", "domain", "name"].index),  # type: ignore[arg-type]
                keys=entry["keys"],
                companies=[
                    DuplicateCompany(
                        id=c.id,
                        name=c.name,
                        city=c.city,
                        audit_class=c.audit_class,
                        lifecycle_stage=c.lifecycle_stage,
                        website=c.website,
                        created_at=c.created_at,
                    )
                    for c in members
                ],
            )
        )
    out.sort(key=lambda g: (-len(g.companies), g.companies[0].name))
    return DuplicatesOut(groups=out, total=len(out))


# --------------------------------------------------------------------------------------------------------
# Merge
# --------------------------------------------------------------------------------------------------------
def _company_fk_tables() -> list[Table]:
    """Every table with a ``company_id`` column (contacts, deals, conversations, tasks, activities, campaign
    recipients, enrollments, memory documents, AI suggestions, ...)."""

    return [
        t
        for t in Base.metadata.sorted_tables
        if "company_id" in t.c and t.name not in ("companies",) and not t.name.endswith("_fts")
    ]


def merge(session: Session, ctx: Ctx, data: MergeIn) -> MergeOut:
    dup_ids = list(dict.fromkeys(data.duplicate_ids))
    if data.primary_id in dup_ids:
        raise AppError("invalid_merge", "لا يمكن دمج الشركة مع نفسها", 422)
    primary = session.get(Company, data.primary_id)
    if primary is None:
        raise AppError("not_found", "الشركة الأساسية غير موجودة", 404, {"id": data.primary_id})
    dups = [session.get(Company, i) for i in dup_ids]
    missing = [i for i, c in zip(dup_ids, dups, strict=True) if c is None]
    if missing:
        raise AppError("not_found", "بعض الشركات غير موجودة", 404, {"missing": missing})
    duplicates: list[Company] = [c for c in dups if c is not None]
    members = {primary.id: primary, **{c.id: c for c in duplicates}}
    for fld, cid in data.field_choices.items():
        if fld not in (*MERGEABLE_FIELDS, "research_json"):
            raise AppError(
                "invalid_field", "حقل غير قابل للدمج", 422, {"field": fld, "allowed": list(MERGEABLE_FIELDS)}
            )
        if cid not in members:
            raise AppError("invalid_choice", "الاختيار يجب أن يكون إحدى الشركات المدمجة", 422, {"field": fld})

    tracked = (*MERGEABLE_FIELDS, "research_json")
    before = audit.snapshot(primary, tracked)
    for fld, cid in data.field_choices.items():
        if fld != "research_json":
            setattr(primary, fld, getattr(members[cid], fld))
    if "name" in data.field_choices:
        primary.name_normalized = normalize_company_name(primary.name)
    # research: duplicates first, primary on top, the explicitly chosen company (if any) wins
    research: dict[str, Any] = {}
    for c in duplicates:
        research.update({k: v for k, v in (c.research_json or {}).items() if k != "merged_into"})
    research.update(primary.research_json or {})
    chosen = data.field_choices.get("research_json")
    if chosen and chosen != primary.id:
        research.update(
            {k: v for k, v in (members[chosen].research_json or {}).items() if k != "merged_into"}
        )
    research.setdefault("merged_from", [])
    research["merged_from"] = list(dict.fromkeys([*research.get("merged_from", []), *dup_ids]))
    primary.research_json = research

    moved: dict[str, int] = defaultdict(int)
    for table in _company_fk_tables():
        values: dict[str, Any] = {"company_id": primary.id}
        if "updated_at" in table.c:
            values["updated_at"] = now_utc()
        result = session.execute(update(table).where(table.c.company_id.in_(dup_ids)).values(**values))
        if result.rowcount:
            moved[table.name] += int(result.rowcount)
    for model in POLYMORPHIC:
        result = session.execute(
            update(model)
            .where(model.entity_type == "company", model.entity_id.in_(dup_ids))
            .values(entity_id=primary.id)
        )
        if result.rowcount:
            moved[model.__tablename__] += int(result.rowcount)
    # tags: move the ones the primary does not have yet, drop the rest (unique constraint)
    have = set(
        session.scalars(
            select(EntityTag.tag_id).where(
                EntityTag.entity_type == "company", EntityTag.entity_id == primary.id
            )
        )
    )
    for et in list(
        session.scalars(
            select(EntityTag).where(EntityTag.entity_type == "company", EntityTag.entity_id.in_(dup_ids))
        )
    ):
        if et.tag_id in have:
            session.delete(et)
        else:
            et.entity_id = primary.id
            have.add(et.tag_id)
            moved["entity_tags"] += 1
    # custom field values: keep the primary's, adopt the duplicates' for fields it lacks
    have_fields = set(
        session.scalars(
            select(CustomFieldValue.field_id).where(
                CustomFieldValue.entity_type == "company", CustomFieldValue.entity_id == primary.id
            )
        )
    )
    for cv in list(
        session.scalars(
            select(CustomFieldValue).where(
                CustomFieldValue.entity_type == "company", CustomFieldValue.entity_id.in_(dup_ids)
            )
        )
    ):
        if cv.field_id in have_fields:
            session.delete(cv)
        else:
            cv.entity_id = primary.id
            have_fields.add(cv.field_id)
            moved["custom_field_values"] += 1
    session.flush()

    for c in duplicates:
        c_before = audit.snapshot(c, ("is_archived", "research_json"))
        c.is_archived = True
        c.research_json = {**(c.research_json or {}), "merged_into": primary.id}
        c.updated_by = ctx.user_id
        session.flush()
        fts.reindex_company(session, c)
        audit.record_change(
            session,
            ctx,
            "company.merged",
            "company",
            c.id,
            c_before,
            audit.snapshot(c, ("is_archived", "research_json")),
        )
        hub.publish_after_commit(session, "company.updated", {"id": c.id})
    primary.updated_by = ctx.user_id
    session.flush()
    fts.reindex_company(session, primary)
    after = audit.snapshot(primary, tracked)
    b, a = audit.diff(before, after)
    audit.record_ctx(
        session,
        ctx,
        "company.merge",
        "company",
        primary.id,
        b or None,
        {**a, "merged_ids": dup_ids, "moved": dict(moved)},
    )
    hub.publish_after_commit(session, "company.updated", {"id": primary.id})
    return MergeOut(primary_id=primary.id, merged_ids=dup_ids, moved=dict(moved))


# --------------------------------------------------------------------------------------------------------
# Bulk
# --------------------------------------------------------------------------------------------------------
def _resolve_tag(session: Session, ctx: Ctx, value: str | None, create: bool) -> Tag | None:
    if not value or not value.strip():
        raise AppError("value_required", "حدد الوسم", 422)
    value = value.strip()
    tag = session.get(Tag, value) or session.scalar(select(Tag).where(Tag.name == value))
    if tag is None and create:
        tag = tags.create_tag(session, ctx, TagCreateIn(name=value))
    return tag


def bulk(session: Session, ctx: Ctx, data: BulkIn) -> BulkOut:
    ids = list(dict.fromkeys(data.ids))
    found = set(session.scalars(select(Company.id).where(Company.id.in_(ids))))
    missing = [i for i in ids if i not in found]
    if missing:
        raise AppError("not_found", "بعض الشركات غير موجودة", 404, {"missing": missing[:50]})
    changed = 0
    action = data.action
    if action == "tag":
        tag = _resolve_tag(session, ctx, data.value, create=True)
        assert tag is not None
        changed = tags.assign(session, ctx, "company", ids, [tag.id])
    elif action == "untag":
        tag = _resolve_tag(session, ctx, data.value, create=False)
        changed = tags.unassign(session, ctx, "company", ids, [tag.id]) if tag else 0
    elif action in ("archive", "unarchive"):
        target = action == "archive"
        for cid in ids:
            company = session.get(Company, cid)
            assert company is not None
            if company.is_archived != target:
                companies_service.set_archived(session, ctx, cid, target)
                changed += 1
    elif action in ("assign_owner", "set_lifecycle"):
        if action == "assign_owner":
            fld = "owner_user_id"
            value = (data.value or "").strip() or None
            if value and session.get(User, value) is None:
                raise AppError("invalid_owner", "المستخدم المسؤول غير موجود", 422, {"owner_user_id": value})
        else:
            fld = "lifecycle_stage"
            value = (data.value or "").strip()
            if value not in {s.value for s in LifecycleStage}:
                raise AppError(
                    "invalid_lifecycle",
                    "مرحلة غير صالحة",
                    422,
                    {"allowed": [s.value for s in LifecycleStage]},
                )
        for cid in ids:
            company = session.get(Company, cid)
            assert company is not None
            if getattr(company, fld) == value:
                continue
            before = {fld: getattr(company, fld)}
            setattr(company, fld, value)
            company.updated_by = ctx.user_id
            audit.record_change(session, ctx, f"company.bulk_{action}", "company", cid, before, {fld: value})
            hub.publish_after_commit(session, "company.updated", {"id": cid})
            changed += 1
    session.flush()
    return BulkOut(action=action, requested=len(ids), changed=changed)
