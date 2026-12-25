"""Companies: CRUD, filters, archive, FTS indexing, audit."""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy import Select, case, delete, false, func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import Ctx, PageParams
from app.core.errors import AppError, conflict
from app.core.normalize import is_valid_email, like_escape, normalize_company_name, normalize_url
from app.core.ws import hub
from app.db import fts
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.customization import EntityTag
from app.models.deals import Deal
from app.models.identity import User
from app.models.timeline import Note, Task
from app.models.whatsapp import Conversation, Message
from app.schemas.crm import (
    MAX_BRIEFS,
    CompanyBriefOut,
    CompanyCounts,
    CompanyCreateIn,
    CompanyDetailOut,
    CompanyOut,
    CompanyPatchIn,
    parse_contact_at,
)
from app.services import audit, contacts, custom_fields, tags
from app.services.common import apply_sort, get_or_404, paginate
from app.services.wa_eligibility import wa_verified_clause

COMPANY_FIELDS = (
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
    "is_archived",
    "research_json",
    "notes_summary",
)

SORTS = {
    "id": Company.id,
    "name": Company.name_normalized,
    "created_at": Company.created_at,
    "updated_at": Company.updated_at,
    "fit_score": Company.fit_score,
    "audit_class": Company.audit_class,
    "city": Company.city,
    "lifecycle_stage": Company.lifecycle_stage,
}


# --------------------------------------------------------------------------------------------------------
# Output
# --------------------------------------------------------------------------------------------------------
def companies_out(session: Session, companies: list[Company]) -> list[CompanyOut]:
    tag_map = tags.tags_for(session, "company", [c.id for c in companies])
    out = []
    for c in companies:
        item = CompanyOut.model_validate(c)
        item.tags = tag_map.get(c.id, [])
        out.append(item)
    return out


def to_out(session: Session, company: Company) -> CompanyOut:
    return companies_out(session, [company])[0]


def counts(session: Session, company_id: str) -> CompanyCounts:
    open_tasks = (
        session.scalar(
            select(func.count(Task.id)).where(Task.company_id == company_id, Task.status == "open")
        )
        or 0
    )
    conversations = (
        session.scalar(select(func.count(Conversation.id)).where(Conversation.company_id == company_id)) or 0
    )
    deals = session.scalar(select(func.count(Deal.id)).where(Deal.company_id == company_id)) or 0
    return CompanyCounts(open_tasks=open_tasks, conversations=conversations, deals=deals)


def detail(session: Session, company_id: str) -> CompanyDetailOut:
    company = get_or_404(session, Company, company_id, "الشركة")
    base = to_out(session, company)
    return CompanyDetailOut(
        **base.model_dump(),
        contacts=contacts.contacts_out(session, contacts.company_contacts(session, company.id)),
        custom_values=custom_fields.values_for(session, "company", company.id),
        counts=counts(session, company.id),
    )


# --------------------------------------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------------------------------------
def _clean_fields(session: Session, values: dict[str, Any]) -> dict[str, Any]:
    out = dict(values)
    for key in ("website", "linkedin"):
        if key in out and out[key] is not None:
            raw = out[key].strip()
            if not raw:
                out[key] = None
                continue
            url = normalize_url(raw)
            if not url:
                raise AppError("invalid_url", "الرابط غير صالح", 422, {"field": key, "value": raw})
            out[key] = url
    if out.get("general_email") is not None:
        raw = out["general_email"].strip()
        if not raw:
            out["general_email"] = None
        else:
            parts = [p for p in re.split(r"[\s,;/|،]+", raw) if p]
            if not parts or not all(is_valid_email(p) for p in parts):
                raise AppError("invalid_email", "البريد الإلكتروني غير صالح", 422, {"value": raw})
            out["general_email"] = " / ".join(p.strip().lower() for p in parts)
    if out.get("owner_user_id"):
        if session.get(User, out["owner_user_id"]) is None:
            raise AppError(
                "invalid_owner", "المستخدم المسؤول غير موجود", 422, {"owner_user_id": out["owner_user_id"]}
            )
    for key in ("lifecycle_stage", "audit_class"):
        if out.get(key) is not None:
            out[key] = str(getattr(out[key], "value", out[key]))
    for key in (
        "legal_name",
        "type",
        "city",
        "region",
        "general_phone",
        "targeting_decision",
        "source",
        "notes_summary",
    ):
        if isinstance(out.get(key), str):
            out[key] = out[key].strip() or None
    return out


# --------------------------------------------------------------------------------------------------------
# Writes
# --------------------------------------------------------------------------------------------------------
def create_company(session: Session, ctx: Ctx, data: CompanyCreateIn) -> Company:
    values = _clean_fields(session, data.model_dump(exclude={"tag_ids"}))
    company = Company(
        **values,
        name_normalized=normalize_company_name(values["name"]),
        is_archived=False,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(company)
    session.flush()
    tags.set_entity_tags(session, ctx, "company", company.id, data.tag_ids)
    fts.reindex_company(session, company)
    audit.record_ctx(
        session, ctx, "company.create", "company", company.id, None, audit.snapshot(company, COMPANY_FIELDS)
    )
    hub.publish_after_commit(session, "company.created", {"id": company.id})
    return company


def update_company(session: Session, ctx: Ctx, company_id: str, data: CompanyPatchIn) -> Company:
    company = get_or_404(session, Company, company_id, "الشركة")
    before = audit.snapshot(company, COMPANY_FIELDS)
    changes = _clean_fields(session, data.model_dump(exclude_unset=True))
    if "name" in changes and not changes["name"]:
        changes.pop("name")
    if "lifecycle_stage" in changes and changes["lifecycle_stage"] is None:
        changes.pop("lifecycle_stage")
    for key, value in changes.items():
        setattr(company, key, value)
    if "name" in changes:
        company.name_normalized = normalize_company_name(company.name)
    company.updated_by = ctx.user_id
    session.flush()
    fts.reindex_company(session, company)
    audit.record_change(
        session, ctx, "company.update", "company", company.id, before, audit.snapshot(company, COMPANY_FIELDS)
    )
    hub.publish_after_commit(session, "company.updated", {"id": company.id})
    return company


def set_archived(session: Session, ctx: Ctx, company_id: str, archived: bool) -> Company:
    company = get_or_404(session, Company, company_id, "الشركة")
    if company.is_archived != archived:
        company.is_archived = archived
        company.updated_by = ctx.user_id
        audit.record_ctx(
            session,
            ctx,
            "company.archive" if archived else "company.unarchive",
            "company",
            company.id,
            {"is_archived": not archived},
            {"is_archived": archived},
        )
        hub.publish_after_commit(session, "company.updated", {"id": company.id})
    return company


def delete_company(session: Session, ctx: Ctx, company_id: str) -> None:
    company = get_or_404(session, Company, company_id, "الشركة")
    contact_ids = list(session.scalars(select(Contact.id).where(Contact.company_id == company.id)))
    conv_filter = or_(
        Conversation.company_id == company.id,
        Conversation.contact_id.in_(contact_ids) if contact_ids else false(),
    )
    messages = (
        session.scalar(
            select(func.count(Message.id))
            .join(Conversation, Conversation.id == Message.conversation_id)
            .where(conv_filter)
        )
        or 0
    )
    deals = session.scalar(select(func.count(Deal.id)).where(Deal.company_id == company.id)) or 0
    if messages or deals:
        raise conflict(
            "has_dependents",
            "لا يمكن حذف شركة لها رسائل أو صفقات؛ استخدم الأرشفة",
            {"messages": messages, "deals": deals},
        )
    audit.record_ctx(
        session, ctx, "company.delete", "company", company.id, audit.snapshot(company, COMPANY_FIELDS), None
    )
    session.execute(delete(Conversation).where(conv_filter))
    contacts.remove_dependents(session, contact_ids)
    fts.delete_company(session, company.id)
    tags.remove_entity(session, "company", company.id)
    custom_fields.remove_entity(session, "company", company.id)
    session.execute(delete(Note).where(Note.entity_type == "company", Note.entity_id == company.id))
    session.delete(company)
    hub.publish_after_commit(session, "company.deleted", {"id": company.id})


# --------------------------------------------------------------------------------------------------------
# Listing
# --------------------------------------------------------------------------------------------------------
def facets(session: Session, is_archived: bool | None = False) -> dict[str, list[dict[str, Any]]]:
    """Distinct cities, types and audit classes with their company counts (filter pickers)."""

    out: dict[str, list[dict[str, Any]]] = {}
    for key, column in (("cities", Company.city), ("types", Company.type), ("classes", Company.audit_class)):
        stmt = select(column, func.count(Company.id)).group_by(column)
        if is_archived is not None:
            stmt = stmt.where(Company.is_archived.is_(is_archived))
        rows = [(v, int(n)) for v, n in session.execute(stmt).all()]
        out[key] = [
            {"value": v, "count": n}
            for v, n in sorted(rows, key=lambda r: (r[0] is None, -r[1], str(r[0] or "")))
        ]
    return out


def _research_text(key: str) -> Any:
    """``research_json[key]`` read in SQL ("" as NULL; a row whose JSON is malformed reads NULL)."""

    value = func.json_extract(Company.research_json, f"$.{key}")
    return func.nullif(case((func.json_valid(Company.research_json) == 1, value), else_=None), "")


# Columns of a brief row: the last-contact time is read in SQL (``_last_contact_at`` before
# ``last_contact_at``, as ``last_contact_of``), so the research data itself never leaves the database.
BRIEF_COLUMNS = (
    Company.id,
    Company.name,
    Company.city,
    Company.audit_class,
    Company.fit_score,
    Company.lifecycle_stage,
    Company.is_archived,
    func.coalesce(_research_text("_last_contact_at"), _research_text("last_contact_at")).label(
        "last_contact_raw"
    ),
)


def list_companies(session: Session, paging: PageParams, **filters: Any) -> tuple[list[CompanyOut], int]:
    """One page of companies for the ``filter_companies`` filters (the grid and the exports)."""

    stmt = filter_companies(session, select(Company), **filters)
    stmt = apply_sort(stmt, paging.sort, SORTS, "-updated_at")
    rows, total = paginate(session, stmt, paging.page, paging.page_size)
    return companies_out(session, rows), total


def company_briefs(
    session: Session, *, sort: str | None = "-fit_score", limit: int = MAX_BRIEFS, **filters: Any
) -> tuple[list[CompanyBriefOut], int]:
    """Every company matching the filters (up to ``limit``) as light rows, and how many match in all."""

    stmt = filter_companies(session, select(*BRIEF_COLUMNS), **filters)
    total = session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = session.execute(apply_sort(stmt, sort, SORTS, "-fit_score").limit(limit)).all()
    items = [
        CompanyBriefOut(
            id=r.id,
            name=r.name,
            city=r.city,
            audit_class=r.audit_class,
            fit_score=r.fit_score,
            lifecycle_stage=r.lifecycle_stage,
            is_archived=r.is_archived,
            last_contact_at=parse_contact_at(r.last_contact_raw),
        )
        for r in rows
    ]
    return items, int(total)


def filtered_company_ids(
    session: Session, *, sort: str | None = "-fit_score", limit: int = MAX_BRIEFS, **filters: Any
) -> list[str]:
    """Ids of the companies matching the filters, in ``sort`` order (campaign audiences)."""

    stmt = apply_sort(filter_companies(session, select(Company.id), **filters), sort, SORTS, "-fit_score")
    return list(session.scalars(stmt.limit(limit)))


def filter_companies(
    session: Session,
    stmt: Select[Any],
    *,
    q: str | None = None,
    audit_class: list[str] | None = None,
    city: list[str] | None = None,
    lifecycle_stage: list[str] | None = None,
    tag: list[str] | None = None,
    owner_user_id: str | None = None,
    has_verified_mobile: bool | None = None,
    is_archived: bool | None = False,
    targeting_decision: str | None = None,
    min_score: float | None = None,
    ids: list[str] | None = None,
) -> Select[Any]:
    """The company filters, in one place for the grid, the exports, the pickers and campaign audiences.

    ``stmt`` selects from ``Company``; ``ids`` limits to those companies (``[]`` = none); ``is_archived``
    None = archived and active."""

    if ids is not None:
        stmt = stmt.where(Company.id.in_(ids))
    if q:
        matched = fts.match_ids(session, "companies_fts", q, limit=5000)
        prefix = like_escape(normalize_company_name(q)) + "%"
        stmt = stmt.where(or_(Company.id.in_(matched), Company.name_normalized.like(prefix, escape="\\")))
    if audit_class:
        stmt = stmt.where(Company.audit_class.in_(audit_class))
    if city:
        stmt = stmt.where(Company.city.in_(city))
    if lifecycle_stage:
        stmt = stmt.where(Company.lifecycle_stage.in_(lifecycle_stage))
    if tag:
        tag_ids = tags.resolve_tag_filter(session, tag)
        tagged = select(EntityTag.entity_id).where(
            EntityTag.entity_type == "company", EntityTag.tag_id.in_(tag_ids)
        )
        stmt = stmt.where(Company.id.in_(tagged))
    if owner_user_id:
        stmt = stmt.where(Company.owner_user_id == owner_user_id)
    if has_verified_mobile is not None:
        verified = (
            select(Contact.company_id)
            .join(ContactChannel, ContactChannel.contact_id == Contact.id)
            .where(
                wa_verified_clause(),  # any phone type a check confirmed on WhatsApp (920 included)
                Contact.company_id.is_not(None),
            )
        )
        stmt = stmt.where(Company.id.in_(verified) if has_verified_mobile else Company.id.not_in(verified))
    if is_archived is not None:
        stmt = stmt.where(Company.is_archived.is_(is_archived))
    if targeting_decision:
        stmt = stmt.where(Company.targeting_decision == targeting_decision)
    if min_score is not None:
        stmt = stmt.where(Company.fit_score >= min_score)
    return stmt
