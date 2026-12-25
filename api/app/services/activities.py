"""Timeline activities: manual call/e-mail/meeting/note logging and the ``log`` helper other services use."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import Ctx, PageParams
from app.core.errors import AppError
from app.core.time import ensure_utc, now_utc
from app.core.ws import hub
from app.db import fts
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.deals import Deal
from app.models.identity import User
from app.models.timeline import Activity
from app.schemas.timeline import ActivityCreateIn, ActivityOut
from app.services import audit
from app.services.common import paginate

CONTACT_KINDS = {"call", "email", "meeting"}
COMPANY_TRACK_FIELDS = ("lifecycle_stage", "research_json")


def log(
    session: Session,
    *,
    kind: str,
    actor_user_id: str | None,
    company_id: str | None = None,
    contact_id: str | None = None,
    deal_id: str | None = None,
    summary: str | None = None,
    payload: dict[str, Any] | None = None,
    ref_table: str | None = None,
    ref_id: str | None = None,
    occurred_at: datetime | None = None,
) -> Activity:
    """Append a timeline row (any kind) and announce it after the commit."""

    row = Activity(
        kind=kind,
        company_id=company_id,
        contact_id=contact_id,
        deal_id=deal_id,
        ref_table=ref_table,
        ref_id=ref_id,
        summary=summary,
        payload_json=audit.jsonable(payload) if payload else None,
        occurred_at=ensure_utc(occurred_at) if occurred_at else now_utc(),
        actor_user_id=actor_user_id,
        created_by=actor_user_id,
        updated_by=actor_user_id,
    )
    session.add(row)
    session.flush()
    hub.publish_after_commit(
        session,
        "activity.created",
        {"id": row.id, "kind": kind, "company_id": company_id, "contact_id": contact_id, "deal_id": deal_id},
    )
    return row


def _names(session: Session, column_id: Any, column_name: Any, ids: set[str]) -> dict[str, str]:
    if not ids:
        return {}
    return dict(session.execute(select(column_id, column_name).where(column_id.in_(ids))).all())


def activities_out(session: Session, rows: list[Activity]) -> list[ActivityOut]:
    users = _names(session, User.id, User.name, {r.actor_user_id for r in rows if r.actor_user_id})
    companies = _names(session, Company.id, Company.name, {r.company_id for r in rows if r.company_id})
    contacts = _names(session, Contact.id, Contact.full_name, {r.contact_id for r in rows if r.contact_id})
    out = []
    for r in rows:
        item = ActivityOut.model_validate(r)
        item.actor_name = users.get(r.actor_user_id) if r.actor_user_id else None
        item.company_name = companies.get(r.company_id) if r.company_id else None
        item.contact_name = contacts.get(r.contact_id) if r.contact_id else None
        out.append(item)
    return out


def list_activities(
    session: Session,
    paging: PageParams,
    *,
    company_id: str | None = None,
    contact_id: str | None = None,
    deal_id: str | None = None,
    kind: list[str] | None = None,
) -> tuple[list[ActivityOut], int]:
    """Newest first (``occurred_at`` then creation order)."""

    stmt = select(Activity)
    if company_id:
        stmt = stmt.where(Activity.company_id == company_id)
    if contact_id:
        stmt = stmt.where(Activity.contact_id == contact_id)
    if deal_id:
        stmt = stmt.where(Activity.deal_id == deal_id)
    if kind:
        stmt = stmt.where(Activity.kind.in_(kind))
    stmt = stmt.order_by(Activity.occurred_at.desc(), Activity.created_at.desc(), Activity.id.desc())
    rows, total = paginate(session, stmt, paging.page, paging.page_size)
    return activities_out(session, rows), total


def resolve_refs(
    session: Session, company_id: str | None, contact_id: str | None, deal_id: str | None
) -> tuple[Company | None, Contact | None, Deal | None]:
    """Validate the optional company/contact/deal references; the company defaults from the deal/contact."""

    contact = session.get(Contact, contact_id) if contact_id else None
    if contact_id and contact is None:
        raise AppError("invalid_contact", "جهة الاتصال غير موجودة", 422, {"contact_id": contact_id})
    deal = session.get(Deal, deal_id) if deal_id else None
    if deal_id and deal is None:
        raise AppError("invalid_deal", "الصفقة غير موجودة", 422, {"deal_id": deal_id})
    if not company_id:
        company_id = (deal.company_id if deal else None) or (contact.company_id if contact else None)
    company = session.get(Company, company_id) if company_id else None
    if company_id and company is None:
        raise AppError("invalid_company", "الشركة غير موجودة", 422, {"company_id": company_id})
    return company, contact, deal


LAST_CONTACT_AT = "_last_contact_at"
LAST_CONTACT_KIND = "_last_contact_kind"
LEGACY_CONTACT_KEYS = ("last_contact_at", "last_contact_kind")


def last_contact(research: dict[str, Any] | None) -> tuple[str | None, str | None]:
    """``(ISO time, kind)`` of the last logged contact, from the new keys or the old ones (before migration
    0003)."""

    r = research if isinstance(research, dict) else {}
    at = r.get(LAST_CONTACT_AT) or r.get("last_contact_at")
    kind = r.get(LAST_CONTACT_KIND) or r.get("last_contact_kind")
    return (str(at) if at else None), (str(kind) if kind else None)


def touch_company_contact(
    session: Session, ctx: Ctx | None, company: Company, kind: str, at: datetime
) -> None:
    """Record the last contact moment and move ``lead`` -> ``contacted``.

    ``companies`` has no ``last_contact_at`` column: the value lives in ``research_json["_last_contact_at"]``
    (ISO UTC) with ``research_json["_last_contact_kind"]`` (keys starting with «_» are operational state, not
    imported research: the research table and the exports skip them; ). The API exposes it as
    ``CompanyOut.last_contact_at``; the old keys without «_» are still read (``last_contact``) and replaced
    here.
    """

    before = audit.snapshot(company, COMPANY_TRACK_FIELDS)
    research = dict(company.research_json or {})
    stamp = ensure_utc(at).isoformat()
    previous, _ = last_contact(research)
    if not previous or str(previous) <= stamp:
        for old in LEGACY_CONTACT_KEYS:
            research.pop(old, None)
        research[LAST_CONTACT_AT] = stamp
        research[LAST_CONTACT_KIND] = kind
        company.research_json = research
    if company.lifecycle_stage == "lead":
        company.lifecycle_stage = "contacted"
    if ctx:
        company.updated_by = ctx.user_id
    session.flush()
    fts.reindex_company(session, company)
    audit.record_change(
        session,
        ctx,
        "company.contacted",
        "company",
        company.id,
        before,
        audit.snapshot(company, COMPANY_TRACK_FIELDS),
    )
    hub.publish_after_commit(session, "company.updated", {"id": company.id})


def create_manual(session: Session, ctx: Ctx, data: ActivityCreateIn) -> tuple[Activity, str | None]:
    """Log a call/e-mail/meeting/note; ``payload_json.next_followup_at`` also creates a follow-up task."""

    company, contact, deal = resolve_refs(session, data.company_id, data.contact_id, data.deal_id)
    if company is None and contact is None and deal is None:
        raise AppError("missing_entity", "حدد الشركة أو جهة الاتصال أو الصفقة", 422)
    payload = data.payload_json.model_dump(mode="json", exclude_none=True) if data.payload_json else None
    occurred_at = ensure_utc(data.occurred_at) if data.occurred_at else now_utc()
    row = log(
        session,
        kind=data.kind,
        actor_user_id=ctx.user_id,
        company_id=company.id if company else None,
        contact_id=contact.id if contact else None,
        deal_id=deal.id if deal else None,
        summary=data.summary,
        payload=payload,
        occurred_at=occurred_at,
    )
    audit.record_ctx(
        session,
        ctx,
        "activity.create",
        "activity",
        row.id,
        None,
        {
            "kind": row.kind,
            "company_id": row.company_id,
            "contact_id": row.contact_id,
            "summary": row.summary,
        },
    )
    task_id: str | None = None
    followup = data.payload_json.next_followup_at if data.payload_json else None
    if followup is not None:
        from app.services import tasks as tasks_service

        name = company.name if company else (contact.full_name if contact else "")
        next_action = data.payload_json.next_action if data.payload_json else None
        title = next_action or f"متابعة: {name}".strip()
        task = tasks_service.create_internal(
            session,
            ctx,
            title=title[:300],
            kind="followup",
            due_at=followup,
            company_id=company.id if company else None,
            contact_id=contact.id if contact else None,
            deal_id=deal.id if deal else None,
            assignee_user_id=ctx.user_id,
            description=data.summary,
        )
        task_id = task.id
    if company is not None and data.kind in CONTACT_KINDS:
        touch_company_contact(session, ctx, company, data.kind, occurred_at)
    return row, task_id
