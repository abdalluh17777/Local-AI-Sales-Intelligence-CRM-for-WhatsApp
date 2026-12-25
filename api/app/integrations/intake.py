"""Website lead intake (``POST /api/intake/lead``) and the review of website requests (,
).

* **Rate limit** per caller (API token, or signed-in user): 20 a minute and 200 a day -> 429 ``rate_limited``
  with ``Retry-After``. Every call counts, duplicates included.
* **Dedupe**: an identical submission (same normalised fields) within 10 minutes answers 200 with
  ``duplicate: true`` and the ids of the first answer; nothing is created again.
* **No match** (no contact channel with the phone/e-mail, no company with the normalised name): a new company
  (``lead``, source «الموقع»), a contact with the submitted channels (``source = website``), the tag «موقع»,
  the task «متابعة طلب من الموقع», an activity, a note with the message, the webhook ``contact.created``.
* **A match is never changed** (an anonymous form must not attach a phone or an e-mail to a real customer, nor
  un-archive a company): no channel, no contact, no tag. The matched company gets a note and a task «طلب من
  الموقع» with the submitted data, an activity, and ``research_json["_intake_pending"]`` (a list, newest
  last) for the «طلب من الموقع» card of the company page, where an operator merges the request
  (``POST /api/companies/{id}/intake/merge``: adds the channels to a contact of the company, or a new contact)
  or dismisses it (``POST /api/companies/{id}/intake/dismiss``).
* The task is due at the next business hour (``business_hours`` setting: now + 1 hour, moved to the next
  business window), reminder 15 minutes before: a lead is never born overdue.
* Notification ``intake.lead`` to the active admins only.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.ids import new_id
from app.core.normalize import (
    is_valid_email,
    normalize_arabic,
    normalize_company_name,
    normalize_email,
    normalize_phone,
)
from app.core.ratelimit import RateLimiter
from app.core.time import next_business_moment, now_utc
from app.db import fts
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.customization import Tag
from app.models.enums import LifecycleStage
from app.models.identity import User
from app.models.timeline import Activity, Note
from app.schemas.crm import ChannelIn, CompanyCreateIn, ContactCreateIn
from app.services import activities, audit, tags, tasks
from app.services import companies as companies_service
from app.services import contacts as contacts_service
from app.services.common import get_or_404
from app.services.notifications import notify
from app.services.settings import get_setting

TAG_NAME = "موقع"
TASK_TITLE = "متابعة طلب من الموقع"
MATCHED_TASK_TITLE = "طلب من الموقع"
DEFAULT_SOURCE = "الموقع"
DEFAULT_CONTACT_NAME = "جهة اتصال من الموقع"
PENDING_KEY = "_intake_pending"
PENDING_MAX = 20
MATCH_LABELS = {"phone": "الجوال", "email": "البريد", "name": "اسم الشركة"}

RATE_PER_MINUTE = 20
RATE_PER_DAY = 200
DEDUPE_MINUTES = 10
REMINDER_BEFORE = timedelta(minutes=15)

# One limiter per caller key (``token:<id>`` / ``user:<id>``), from the shared module.
LIMITER = RateLimiter(
    "intake",
    [(RATE_PER_MINUTE, 60), (RATE_PER_DAY, 86400)],
    message_ar="طلبات كثيرة من هذا المفتاح؛ حاول لاحقاً",
)


# --------------------------------------------------------------------------------------------------------
# Rate limit
# --------------------------------------------------------------------------------------------------------
def check_rate(key: str) -> None:
    """Count one call of ``key``; 429 ``rate_limited`` (with ``Retry-After``) over 20/minute or 200/day."""

    LIMITER.hit(key)


def reset_rate_limits() -> None:
    LIMITER.reset()


# --------------------------------------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------------------------------------
def _site_tag(session: Session, ctx: Ctx) -> Tag:
    key = normalize_arabic(TAG_NAME)
    for tag in session.scalars(select(Tag)):
        if normalize_arabic(tag.name) == key:
            return tag
    tag = Tag(name=TAG_NAME, color="#0f766e", created_by=ctx.user_id, updated_by=ctx.user_id)
    session.add(tag)
    session.flush()
    audit.record_ctx(session, ctx, "tag.create", "tag", tag.id, None, {"name": tag.name, "source": "intake"})
    return tag


def _by_channel(session: Session, phone: str | None, email: str | None) -> tuple[Contact | None, str | None]:
    for value, why in ((phone, "phone"), (email, "email")):
        if not value:
            continue
        dup = contacts_service.find_duplicate(session, value)
        if dup is not None:
            contact = session.get(Contact, dup.contact_id)
            if contact is not None:
                return contact, why
    return None, None


def _by_name(session: Session, name: str) -> Company | None:
    key = normalize_company_name(name)
    if not key:
        return None
    return session.scalars(
        select(Company)
        .where(Company.name_normalized == key)
        .order_by(Company.is_archived, Company.created_at)
        .limit(1)
    ).first()


def next_business_hour(session: Session, now: datetime | None = None) -> datetime:
    """Due time of an intake task: one hour from now, inside business hours (the next window otherwise)."""

    now = now or now_utc()
    hours = get_setting(session, "business_hours")
    try:
        return next_business_moment(now + timedelta(hours=1), hours if isinstance(hours, dict) else None)
    except ValueError:  # no business day configured
        return now + timedelta(hours=1)


def fingerprint(data: dict[str, Any]) -> str:
    """The same submission twice (letter variants, spacing and case ignored) has the same fingerprint."""

    parts = {
        "company": normalize_company_name(data.get("company_name") or ""),
        "contact": normalize_company_name(data.get("contact_name") or ""),
        "phone": data.get("phone") or "",
        "email": data.get("email") or "",
        "city": normalize_company_name(data.get("city") or ""),
        "source": normalize_company_name(data.get("source") or ""),
        "note": " ".join(normalize_arabic(data.get("note") or "").split()),
    }
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def _duplicate_of(session: Session, fp: str) -> dict[str, Any] | None:
    since = now_utc() - timedelta(minutes=DEDUPE_MINUTES)
    row = session.scalars(
        select(Activity)
        .where(
            Activity.kind == "lead_intake",
            Activity.occurred_at >= since,
            func.json_extract(Activity.payload_json, "$.fingerprint") == fp,
        )
        .order_by(Activity.occurred_at.desc())
        .limit(1)
    ).first()
    if row is None:
        return None
    result = dict((row.payload_json or {}).get("result") or {})
    if not result.get("company_id"):
        return None
    result.update(activity_id=row.id, duplicate=True)
    return result


def _notify_admins(session: Session, title: str, body: str | None, link: str) -> None:
    admins = list(session.scalars(select(User.id).where(User.is_active.is_(True), User.role == "admin")))
    for admin_id in admins:
        notify(session, admin_id, "intake.lead", title, body, link)


def pending_requests(company: Company) -> list[dict[str, Any]]:
    value = (company.research_json or {}).get(PENDING_KEY)
    if isinstance(value, dict):
        value = [value]
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def _set_pending(session: Session, company: Company, items: list[dict[str, Any]], ctx: Ctx) -> None:
    research = dict(company.research_json or {})
    if items:
        research[PENDING_KEY] = items[-PENDING_MAX:]
    else:
        research.pop(PENDING_KEY, None)
    company.research_json = research
    company.updated_by = ctx.user_id
    session.flush()
    fts.reindex_company(session, company)


# --------------------------------------------------------------------------------------------------------
# Intake
# --------------------------------------------------------------------------------------------------------
def intake_lead(session: Session, ctx: Ctx, data: dict[str, Any]) -> dict[str, Any]:
    company_name = str(data.get("company_name") or "").strip()
    if not company_name:
        raise AppError("company_required", "اسم الشركة مطلوب", 422)
    contact_name = str(data.get("contact_name") or "").strip() or None
    phone_raw = str(data.get("phone") or "").strip() or None
    email_raw = str(data.get("email") or "").strip() or None
    phone = normalize_phone(phone_raw) if phone_raw else None
    if phone_raw and not phone:
        raise AppError("invalid_phone", "رقم الهاتف غير صالح", 422, {"value": phone_raw})
    email = normalize_email(email_raw) if email_raw else None
    if email_raw and not (email and is_valid_email(email)):
        raise AppError("invalid_email", "البريد الإلكتروني غير صالح", 422, {"value": email_raw})
    source = str(data.get("source") or "").strip()[:200] or DEFAULT_SOURCE
    note = str(data.get("note") or "").strip() or None
    city = str(data.get("city") or "").strip() or None
    submitted = {
        "company_name": company_name,
        "contact_name": contact_name,
        "phone": phone,
        "email": email,
        "city": city,
        "source": source,
        "note": note,
    }
    fp = fingerprint(submitted)
    duplicate = _duplicate_of(session, fp)
    if duplicate is not None:
        return duplicate

    contact, matched_by = _by_channel(session, phone, email)
    company = session.get(Company, contact.company_id) if contact is not None and contact.company_id else None
    if company is None:
        company = _by_name(session, company_name)
        if company is not None and matched_by is None:
            matched_by = "name"
    matched = matched_by is not None
    created_company = company is None
    if company is None:
        # a known phone/e-mail whose contact has no company: the request still needs a company of its own
        company = companies_service.create_company(
            session,
            ctx,
            CompanyCreateIn(name=company_name, city=city, source=source, lifecycle_stage=LifecycleStage.lead),
        )

    lines = [f"المصدر: {source}"]
    if matched:
        lines.insert(0, f"طابق سجلاً موجوداً ({MATCH_LABELS.get(matched_by or '', '')}): لم يُعدَّل شيء")
        lines.append(f"اسم الشركة في الطلب: {company_name}")
    if contact_name:
        lines.append(f"الاسم: {contact_name}")
    if phone:
        lines.append(f"الجوال: {phone}")
    if email:
        lines.append(f"البريد: {email}")
    if city:
        lines.append(f"المدينة: {city}")
    if note:
        lines.append(f"الرسالة: {note}")

    created_contact = False
    tag_id: str | None = None
    if not matched:
        if contact_name or phone or email:
            channels = [ChannelIn(value_raw=v, source="website") for v in (phone_raw, email) if v]
            contact = contacts_service.create_contact(
                session,
                ctx,
                ContactCreateIn(
                    company_id=company.id,
                    full_name=contact_name or DEFAULT_CONTACT_NAME,
                    channels=channels,
                    source="website",
                ),
            )
            created_contact = True
        tag = _site_tag(session, ctx)
        tags.assign(session, ctx, "company", [company.id], [tag.id])
        tag_id = tag.id
    # the timeline/task contact: the new contact, or the matched contact when it belongs to this company
    linked = contact if contact is not None and contact.company_id == company.id else None
    activity = activities.log(
        session,
        kind="lead_intake",
        actor_user_id=ctx.user_id,
        company_id=company.id,
        contact_id=linked.id if linked else None,
        summary=("طلب من الموقع لسجل موجود" if matched else "طلب جديد من الموقع")
        + (f": {note[:200]}" if note else ""),
        payload={**submitted, "matched_by": matched_by, "fingerprint": fp},
    )
    note_row = None
    if note or matched:
        note_row = Note(
            entity_type="company",
            entity_id=company.id,
            body_md=f"**{MATCHED_TASK_TITLE}**\n\n" + "\n".join(f"- {line}" for line in lines),
            is_pinned=False,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        session.add(note_row)
        session.flush()
    due = next_business_hour(session)
    task = tasks.create_internal(
        session,
        ctx,
        title=MATCHED_TASK_TITLE if matched else TASK_TITLE,
        kind="followup",
        due_at=due,
        reminder_at=due - REMINDER_BEFORE,
        company_id=company.id,
        contact_id=linked.id if linked else None,
        assignee_user_id=company.owner_user_id,
        description="\n".join(lines),
        priority="high",
    )
    if matched:
        entry = {
            "id": new_id(),
            "at": now_utc().isoformat(),
            **submitted,
            "note": (note or "")[:1000] or None,
            "matched_by": matched_by,
            "matched_contact_id": contact.id if contact is not None else None,
            "matched_contact_name": contact.full_name if contact is not None else None,
            "task_id": task.id,
            "note_id": note_row.id if note_row else None,
        }
        _set_pending(session, company, [*pending_requests(company), entry], ctx)
    who = contact_name or (contact.full_name if created_contact and contact else None)
    _notify_admins(
        session,
        ("طلب من الموقع لسجل موجود: " if matched else "طلب جديد من الموقع: ") + company.name,
        " — ".join(x for x in (who, phone, email, note[:200] if note else None) if x) or None,
        f"/companies/{company.id}",
    )
    result = {
        "company_id": company.id,
        "company_name": company.name,
        "contact_id": contact.id if created_contact and contact else None,
        "created_company": created_company,
        "created_contact": created_contact,
        "matched_by": matched_by,
        "pending_review": matched,
        "duplicate": False,
        "added_channels": [],
        "task_id": task.id,
        "activity_id": activity.id,
        "note_id": note_row.id if note_row else None,
        "tag_id": tag_id,
    }
    stored = {k: v for k, v in result.items() if k != "activity_id"}
    activity.payload_json = {**(activity.payload_json or {}), "result": stored}  # for the 10-minute dedupe
    audit.record_ctx(session, ctx, "intake.lead", "company", company.id, None, result)
    return result


# --------------------------------------------------------------------------------------------------------
# Review of a website request on a matched company («طلب من الموقع» card)
# --------------------------------------------------------------------------------------------------------
def _entry(company: Company, entry_id: str | None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    items = pending_requests(company)
    if not items:
        raise AppError("no_intake_pending", "لا يوجد طلب من الموقع بانتظار المراجعة", 404)
    if entry_id is None:
        return items, items[-1]
    for item in items:
        if item.get("id") == entry_id:
            return items, item
    raise AppError("not_found", "طلب الموقع غير موجود", 404, {"entry_id": entry_id})


def merge_request(
    session: Session,
    ctx: Ctx,
    company_id: str,
    entry_id: str | None,
    contact_id: str | None,
    full_name: str | None,
) -> dict[str, Any]:
    """«دمج»: the submitted phone / e-mail join a contact of the company (``contact_id``) or a new contact
    (``full_name``, default the submitted name). Channels that already belong to someone are skipped."""

    company = get_or_404(session, Company, company_id, "الشركة")
    items, item = _entry(company, entry_id)
    added: list[str] = []
    skipped: list[dict[str, Any]] = []
    fresh: list[str] = []
    for value in [v for v in (item.get("phone"), item.get("email")) if v]:
        dup = contacts_service.find_duplicate(session, value)
        if dup is not None:
            skipped.append({"value": value, "reason": "exists", "contact_id": dup.contact_id})
        else:
            fresh.append(value)
    created_contact = False
    target: Contact | None = None
    if contact_id:
        target = session.get(Contact, contact_id)
        if target is None or target.company_id != company.id:
            raise AppError(
                "invalid_contact", "جهة الاتصال ليست من هذه الشركة", 422, {"contact_id": contact_id}
            )
        loaded = contacts_service.load(session, target.id)
        for value in fresh:
            contacts_service.add_channels(session, ctx, loaded, ChannelIn(value_raw=value, source="website"))
            added.append(value)
    elif fresh or full_name or item.get("contact_name"):
        target = contacts_service.create_contact(
            session,
            ctx,
            ContactCreateIn(
                company_id=company.id,
                full_name=(full_name or item.get("contact_name") or DEFAULT_CONTACT_NAME).strip()[:200],
                channels=[ChannelIn(value_raw=v, source="website") for v in fresh],
                source="website",
            ),
        )
        created_contact = True
        added = list(fresh)
    tag = _site_tag(session, ctx)
    tags.assign(session, ctx, "company", [company.id], [tag.id])
    remaining = [i for i in items if i is not item]
    _set_pending(session, company, remaining, ctx)
    result = {
        "company_id": company.id,
        "entry_id": item.get("id"),
        "contact_id": target.id if target is not None else None,
        "created_contact": created_contact,
        "added_channels": added,
        "skipped_channels": skipped,
        "pending": len(remaining),
    }
    audit.record_ctx(session, ctx, "intake.merge", "company", company.id, None, result)
    return result


def dismiss_request(session: Session, ctx: Ctx, company_id: str, entry_id: str | None) -> dict[str, Any]:
    """«تجاهل»: forget one website request (``entry_id``) or every pending one (no id)."""

    company = get_or_404(session, Company, company_id, "الشركة")
    items = pending_requests(company)
    if not items:
        raise AppError("no_intake_pending", "لا يوجد طلب من الموقع بانتظار المراجعة", 404)
    if entry_id is None:
        dropped, remaining = items, []
    else:
        _, item = _entry(company, entry_id)
        dropped, remaining = [item], [i for i in items if i is not item]
    _set_pending(session, company, remaining, ctx)
    result = {
        "company_id": company.id,
        "entry_id": entry_id,
        "contact_id": None,
        "created_contact": False,
        "added_channels": [],
        "skipped_channels": [],
        "pending": len(remaining),
    }
    audit.record_ctx(
        session, ctx, "intake.dismiss", "company", company.id, None, {**result, "dismissed": len(dropped)}
    )
    return result
