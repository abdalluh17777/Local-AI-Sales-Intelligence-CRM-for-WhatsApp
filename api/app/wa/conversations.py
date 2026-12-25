"""Conversations API service: list/filter, detail with paginated messages, assign, attach, state, Today."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.orm import Session, selectinload

from app.campaigns import effects
from app.campaigns.effects import OPEN_SENDS
from app.campaigns.policy import day_bounds, load_policy, local_day
from app.core.deps import Ctx
from app.core.errors import AppError, conflict, not_found
from app.core.normalize import classify_phone, normalize_person_name
from app.core.time import now_utc
from app.core.ws import hub
from app.db import fts
from app.models.ai import AiSuggestion
from app.models.campaigns import CampaignRecipient, ScheduledSend
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.identity import User
from app.models.timeline import Activity
from app.models.whatsapp import Conversation, Message
from app.services import audit
from app.services.contacts import find_duplicate
from app.wa.service import (
    INBOUND_VALUES,
    OUTBOUND_VALUES,
    SUSPECTED_OPT_OUT,
    OptOutMatch,
    add_message_activity,
    apply_opt_out,
    e164_from_jid,
    message_dict,
    opt_out_reason,
    snippet,
)

LAST_ACTIVITY = func.max(
    func.coalesce(Conversation.last_inbound_at, Conversation.created_at),
    func.coalesce(Conversation.last_outbound_at, Conversation.created_at),
)
STATES = ("new", "awaiting_reply", "replied", "engaged", "closed", "opted_out")


def _channel_kind(e164: str) -> str:
    cls = classify_phone(e164)
    if cls in ("landline", "unified920"):
        return cls
    return "landline" if cls == "tollfree" else "mobile"


def _last_activity(c: Conversation) -> datetime | None:
    times = [t for t in (c.last_inbound_at, c.last_outbound_at, c.created_at) if t is not None]
    return max(times) if times else None


def conversation_items(session: Session, convs: list[Conversation]) -> list[dict[str, Any]]:
    if not convs:
        return []
    ids = [c.id for c in convs]
    company_ids = {c.company_id for c in convs if c.company_id}
    contact_ids = {c.contact_id for c in convs if c.contact_id}
    companies = (
        dict(session.execute(select(Company.id, Company.name).where(Company.id.in_(company_ids))).all())
        if company_ids
        else {}
    )
    contacts = (
        dict(session.execute(select(Contact.id, Contact.full_name).where(Contact.id.in_(contact_ids))).all())
        if contact_ids
        else {}
    )
    rn = (
        func.row_number()
        .over(partition_by=Message.conversation_id, order_by=(Message.occurred_at.desc(), Message.id.desc()))
        .label("rn")
    )
    sub = (
        select(
            Message.id,
            Message.conversation_id,
            Message.body,
            Message.direction,
            Message.status,
            Message.occurred_at,
            rn,
        )
        .where(Message.conversation_id.in_(ids))
        .subquery()
    )
    last = {
        row.conversation_id: {
            "id": row.id,
            "body": snippet(row.body) if row.body else None,
            "direction": row.direction,
            "status": row.status,
            "occurred_at": row.occurred_at,
        }
        for row in session.execute(select(sub).where(sub.c.rn == 1)).all()
    }
    out = []
    for c in convs:
        unknown = c.company_id is None and c.contact_id is None
        out.append(
            {
                "id": c.id,
                "wa_account_id": c.wa_account_id,
                "wa_jid": c.wa_jid,
                "phone": e164_from_jid(c.wa_jid),
                "state": c.state,
                "company_id": c.company_id,
                "company_name": companies.get(c.company_id),
                "contact_id": c.contact_id,
                "contact_name": contacts.get(c.contact_id),
                "contact_channel_id": c.contact_channel_id,
                "is_unknown": unknown,
                "push_name": c.ai_summary if unknown else None,
                "unread_count": c.unread_count or 0,
                "last_inbound_at": c.last_inbound_at,
                "last_outbound_at": c.last_outbound_at,
                "last_activity_at": _last_activity(c),
                "awaiting_until": c.awaiting_until,
                "assigned_user_id": c.assigned_user_id,
                "intent": c.ai_intent_latest,
                "needs_attention": c.ai_intent_latest == SUSPECTED_OPT_OUT,
                "ai_summary": None if unknown else c.ai_summary,
                "last_message": last.get(c.id),
                "created_at": c.created_at,
            }
        )
    return out


def list_conversations(
    session: Session,
    *,
    state: list[str] | None = None,
    account_id: str | None = None,
    assigned_user_id: str | None = None,
    unread: bool = False,
    intent: list[str] | None = None,
    company_id: str | None = None,
    contact_id: str | None = None,
    unknown: bool = False,
    q: str | None = None,
    page: int = 1,
    page_size: int = 50,
) -> tuple[list[dict[str, Any]], int]:
    stmt = select(Conversation)
    if state:
        stmt = stmt.where(Conversation.state.in_(state))
    if account_id:
        stmt = stmt.where(Conversation.wa_account_id == account_id)
    if assigned_user_id:
        stmt = stmt.where(Conversation.assigned_user_id == assigned_user_id)
    if unread:
        stmt = stmt.where(Conversation.unread_count > 0)
    if intent:
        stmt = stmt.where(Conversation.ai_intent_latest.in_(intent))
    if company_id:
        stmt = stmt.where(Conversation.company_id == company_id)
    if contact_id:
        stmt = stmt.where(Conversation.contact_id == contact_id)
    if unknown:
        stmt = stmt.where(Conversation.company_id.is_(None), Conversation.contact_id.is_(None))
    if q and q.strip():
        message_ids = fts.match_ids(session, "messages_fts", q, limit=5000)
        conds = []
        if message_ids:
            conds.append(
                Conversation.id.in_(select(Message.conversation_id).where(Message.id.in_(message_ids)))
            )
        company_ids = fts.match_ids(session, "companies_fts", q, limit=2000)
        if company_ids:
            conds.append(Conversation.company_id.in_(company_ids))
        contact_ids = fts.match_ids(session, "contacts_fts", q, limit=2000)
        if contact_ids:
            conds.append(Conversation.contact_id.in_(contact_ids))
        digits = "".join(ch for ch in q if ch.isdigit())
        if len(digits) >= 5:
            conds.append(Conversation.wa_jid.like(f"%{digits.lstrip('0')}%"))
        name = normalize_person_name(q)
        if name:
            conds.append(Conversation.ai_summary.like(f"%{q.strip()}%"))
        stmt = stmt.where(or_(*conds)) if conds else stmt.where(Conversation.id.is_(None))
    total = int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = list(
        session.scalars(
            stmt.order_by(LAST_ACTIVITY.desc(), Conversation.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
    )
    return conversation_items(session, rows), total


def get_conversation(session: Session, conversation_id: str) -> Conversation:
    conv = session.get(Conversation, conversation_id)
    if conv is None:
        raise not_found("المحادثة", {"id": conversation_id})
    return conv


def detail(session: Session, conversation_id: str, before: str | None, limit: int) -> dict[str, Any]:
    conv = get_conversation(session, conversation_id)
    company = session.get(Company, conv.company_id) if conv.company_id else None
    contact = session.get(Contact, conv.contact_id) if conv.contact_id else None
    channel = session.get(ContactChannel, conv.contact_channel_id) if conv.contact_channel_id else None
    stmt = select(Message).where(Message.conversation_id == conv.id)
    if before:
        pivot = session.get(Message, before)
        if pivot is None or pivot.conversation_id != conv.id:
            raise AppError("invalid_cursor", "مؤشر الصفحة غير صالح", 422, {"before": before})
        stmt = stmt.where(
            or_(
                Message.occurred_at < pivot.occurred_at,
                and_(Message.occurred_at == pivot.occurred_at, Message.id < pivot.id),
            )
        )
    rows = list(
        session.scalars(stmt.order_by(Message.occurred_at.desc(), Message.id.desc()).limit(limit + 1))
    )
    has_more = len(rows) > limit
    rows = list(reversed(rows[:limit]))
    return {
        "conversation": conversation_items(session, [conv])[0],
        "company": {
            "id": company.id,
            "name": company.name,
            "city": company.city,
            "audit_class": company.audit_class,
            "lifecycle_stage": company.lifecycle_stage,
            "fit_score": company.fit_score,
        }
        if company
        else None,
        "contact": {
            "id": contact.id,
            "full_name": contact.full_name,
            "role": contact.role,
            "is_decision_maker": contact.is_decision_maker,
            "consent_status": contact.consent_status,
        }
        if contact
        else None,
        "channel": {
            "id": channel.id,
            "kind": channel.kind,
            "value_e164": channel.value_e164,
            "wa_jid": channel.wa_jid,
            "wa_exists": channel.wa_exists,
            "wa_business_name": channel.wa_business_name,
        }
        if channel
        else None,
        "messages": [message_dict(m) for m in rows],
        "has_more": has_more,
        "next_before": rows[0].id if has_more and rows else None,
        "hold": hold_info(session, conv),
    }


# --------------------------------------------------------------------------------------------------------
# Suspected opt-out: confirm or release
# --------------------------------------------------------------------------------------------------------
def _flagged_message(session: Session, conv: Conversation) -> Message | None:
    """The newest inbound message the opt-out matcher flagged (``raw_json.opt_out``)."""

    for m in session.scalars(
        select(Message)
        .where(Message.conversation_id == conv.id, Message.direction.in_(INBOUND_VALUES))
        .order_by(Message.occurred_at.desc(), Message.id.desc())
        .limit(50)
    ):
        if isinstance((m.raw_json or {}).get("opt_out"), dict):
            return m
    return None


def _person(session: Session, conv: Conversation) -> tuple[ContactChannel | None, Contact | None]:
    channel = session.get(ContactChannel, conv.contact_channel_id) if conv.contact_channel_id else None
    contact = session.get(Contact, conv.contact_id) if conv.contact_id else None
    return channel, contact


def hold_info(session: Session, conv: Conversation) -> dict[str, Any] | None:
    """``{suspected_opt_out, keyword, rule, message_id, text, held_sends}`` while the operator must decide."""

    channel, contact = _person(session, conv)
    held = effects.held_count(session, contact, channel)
    suspected = conv.ai_intent_latest == SUSPECTED_OPT_OUT
    if not suspected and not held:
        return None
    flagged = _flagged_message(session, conv)
    info = (flagged.raw_json or {}).get("opt_out") if flagged is not None else None
    return {
        "suspected_opt_out": suspected,
        "keyword": (info or {}).get("keyword"),
        "rule": (info or {}).get("rule"),
        "message_id": flagged.id if flagged is not None else None,
        "text": flagged.body if flagged is not None else None,
        "held_sends": held,
    }


def _latest_triage_intent(session: Session, conv: Conversation) -> str | None:
    for s in session.scalars(
        select(AiSuggestion)
        .where(AiSuggestion.conversation_id == conv.id)
        .order_by(AiSuggestion.created_at.desc())
        .limit(20)
    ):
        intent = (s.payload_json or {}).get("intent")
        if isinstance(intent, str) and intent:
            return intent[:40]
    return None


def confirm_opt_out(
    session: Session, ctx: Ctx, conversation_id: str, reason: str | None = None
) -> Conversation:
    """The operator confirms an opt-out: blocklist (with the matched keyword and the full message), consent,
    conversation ``opted_out``, waiting and held sends cancelled, enrollments stopped."""

    conv = get_conversation(session, conversation_id)
    if conv.state == "opted_out":
        raise conflict("opted_out", "المحادثة ملغاة الاشتراك بالفعل")
    channel, contact = _person(session, conv)
    flagged = _flagged_message(session, conv)
    info = (flagged.raw_json or {}).get("opt_out") if flagged is not None else None
    if info:
        match = OptOutMatch(str(info.get("keyword") or ""), False, str(info.get("rule") or "keyword"))
        why = opt_out_reason(match, flagged.body if flagged is not None else None) + " (تأكيد المشغل)"
        source = "opt_out_keyword"
    else:
        why = "طلب إيقاف التواصل (تأكيد المشغل)"
        source = "manual"
    if reason and reason.strip():
        why = f"{why} — {reason.strip()}"
    before = {"state": conv.state, "intent": conv.ai_intent_latest}
    apply_opt_out(session, conv, channel, contact, reason=why, source=source)
    effects.on_opt_out(session, conv, channel, contact)
    effects.stop_for_opt_out(
        session, e164=(channel.value_e164 if channel else None) or e164_from_jid(conv.wa_jid), jid=conv.wa_jid
    )
    conv.ai_intent_latest = "opt_out"
    conv.updated_by = ctx.user_id
    audit.record_change(
        session,
        ctx,
        "conversation.opt_out",
        "conversation",
        conv.id,
        before,
        {"state": conv.state, "intent": conv.ai_intent_latest, "reason": why[:500]},
    )
    _publish(session, conv)
    from app.integrations.events import emit, message_payload

    last = (
        flagged
        or session.scalars(
            select(Message)
            .where(Message.conversation_id == conv.id, Message.direction.in_(INBOUND_VALUES))
            .order_by(Message.occurred_at.desc())
            .limit(1)
        ).first()
    )
    if last is not None:
        emit(session, "inbox.opt_out", message_payload(session, conv, last, confirmed_by="operator"))
    return conv


def delete_conversation(
    session: Session, ctx: Ctx, conversation_id: str, *, force: bool = False
) -> dict[str, Any]:
    """Delete a conversation and its messages (admin). Only ``closed`` / ``opted_out`` ones unless ``force``.
    Campaign recipients keep their row (``message_id`` cleared), the ``wa_message`` timeline rows of its
    messages and their search entries go, its AI suggestions go with it (cascade). The blocklist is kept."""

    conv = get_conversation(session, conversation_id)
    if conv.state not in ("closed", "opted_out") and not force:
        raise conflict(
            "conversation_active",
            "أغلق المحادثة أولاً أو احذفها مع force=1",
            {"state": conv.state},
        )
    msg_ids = list(session.scalars(select(Message.id).where(Message.conversation_id == conv.id)))
    for i in range(0, len(msg_ids), 500):
        chunk = msg_ids[i : i + 500]
        for mid in chunk:
            fts.delete_message(session, mid)
        session.execute(
            update(CampaignRecipient).where(CampaignRecipient.message_id.in_(chunk)).values(message_id=None)
        )
        session.execute(
            delete(Activity).where(
                Activity.ref_table == "messages", Activity.ref_id.in_(chunk), Activity.kind == "wa_message"
            )
        )
    session.execute(delete(Message).where(Message.conversation_id == conv.id))
    before = {
        "wa_jid": conv.wa_jid,
        "state": conv.state,
        "company_id": conv.company_id,
        "contact_id": conv.contact_id,
        "wa_account_id": conv.wa_account_id,
        "messages": len(msg_ids),
    }
    audit.record_ctx(session, ctx, "conversation.delete", "conversation", conv.id, before, {"force": force})
    session.delete(conv)
    session.flush()
    hub.publish_after_commit(
        session, "inbox.conversation", {"conversation_id": conversation_id, "deleted": True}
    )
    return {"id": conversation_id, "deleted": True, "messages": len(msg_ids)}


def release_hold(
    session: Session, ctx: Ctx, conversation_id: str, *, resume: bool = False
) -> tuple[Conversation, dict[str, int]]:
    """Not an opt-out: clear ``needs_attention`` and resolve the held sends (``effects.release_holds``)."""

    conv = get_conversation(session, conversation_id)
    if conv.state == "opted_out":
        raise conflict("opted_out", "المحادثة ملغاة الاشتراك؛ لا يوجد ما يُستأنف")
    channel, contact = _person(session, conv)
    suspected = conv.ai_intent_latest == SUSPECTED_OPT_OUT
    if not suspected and not effects.held_count(session, contact, channel):
        raise conflict("no_hold", "لا يوجد إيقاف مؤقت لهذه المحادثة")
    result = effects.release_holds(session, conv, channel, contact, resume=resume)
    if suspected:
        conv.ai_intent_latest = _latest_triage_intent(session, conv)
    conv.updated_by = ctx.user_id
    audit.record_ctx(
        session,
        ctx,
        "conversation.release_hold",
        "conversation",
        conv.id,
        {"intent": SUSPECTED_OPT_OUT if suspected else conv.ai_intent_latest},
        {"intent": conv.ai_intent_latest, "resume": resume, **result},
    )
    _publish(session, conv)
    return conv, result


def _publish(session: Session, conv: Conversation) -> None:
    hub.publish_after_commit(
        session,
        "inbox.conversation",
        {
            "conversation_id": conv.id,
            "state": conv.state,
            "unread_count": conv.unread_count,
            "assigned_user_id": conv.assigned_user_id,
            "company_id": conv.company_id,
            "contact_id": conv.contact_id,
        },
    )


def assign(session: Session, ctx: Ctx, conversation_id: str, user_id: str | None) -> Conversation:
    conv = get_conversation(session, conversation_id)
    if user_id and session.get(User, user_id) is None:
        raise AppError("invalid_user", "المستخدم غير موجود", 422, {"user_id": user_id})
    before = conv.assigned_user_id
    conv.assigned_user_id = user_id
    conv.updated_by = ctx.user_id
    audit.record_change(
        session,
        ctx,
        "conversation.assign",
        "conversation",
        conv.id,
        {"assigned_user_id": before},
        {"assigned_user_id": user_id},
    )
    _publish(session, conv)
    return conv


def set_state(session: Session, ctx: Ctx, conversation_id: str, state: str) -> Conversation:
    conv = get_conversation(session, conversation_id)
    if conv.state == "opted_out":
        raise conflict("opted_out", "المحادثة ملغاة الاشتراك ولا يمكن إعادة فتحها")
    before = conv.state
    conv.state = state
    if state == "closed":
        conv.awaiting_until = None
    conv.updated_by = ctx.user_id
    audit.record_change(
        session, ctx, "conversation.state", "conversation", conv.id, {"state": before}, {"state": state}
    )
    _publish(session, conv)
    return conv


def attach(session: Session, ctx: Ctx, conversation_id: str, data: dict[str, Any]) -> Conversation:
    """Link an unknown-number conversation to a company (and a contact, created when not given)."""

    conv = get_conversation(session, conversation_id)
    company = session.get(Company, data["company_id"])
    if company is None:
        raise not_found("الشركة", {"id": data["company_id"]})
    if data.get("contact_id"):
        contact = session.scalar(
            select(Contact).options(selectinload(Contact.channels)).where(Contact.id == data["contact_id"])
        )
        if contact is None:
            raise not_found("جهة الاتصال", {"id": data["contact_id"]})
        if contact.company_id not in (None, company.id):
            raise AppError("contact_company_mismatch", "جهة الاتصال تتبع شركة أخرى", 422)
        if contact.company_id is None:
            contact.company_id = company.id
    else:
        name = (data.get("contact_name") or conv.ai_summary or "جهة اتصال واتساب").strip()
        contact = Contact(
            company_id=company.id,
            full_name=name,
            name_normalized=normalize_person_name(name),
            consent_status="unknown",
            is_decision_maker=False,
            source="whatsapp",
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        contact.channels = []
        session.add(contact)
        session.flush()
        audit.record_ctx(
            session,
            ctx,
            "contact.create",
            "contact",
            contact.id,
            None,
            {"full_name": name, "source": "whatsapp"},
        )
    channel = next((ch for ch in contact.channels if ch.wa_jid == conv.wa_jid), None)
    e164 = e164_from_jid(conv.wa_jid)
    if channel is None and e164:
        existing = find_duplicate(session, e164)
        if existing is not None and existing.contact_id != contact.id:
            raise conflict(
                "duplicate_channel",
                "الرقم مسجل لجهة اتصال أخرى؛ اربط المحادثة بها",
                {"contact_id": existing.contact_id, "channel_id": existing.id},
            )
        channel = existing
        if channel is None:
            channel = ContactChannel(
                kind=_channel_kind(e164),
                value_raw=e164,
                value_e164=e164,
                value_normalized=e164,
                is_primary=not any(ch.kind == "mobile" for ch in contact.channels),
                source="whatsapp",
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
            contact.channels.append(channel)
    if channel is not None:
        channel.wa_jid = conv.wa_jid
        channel.wa_exists = True
        channel.wa_checked_at = channel.wa_checked_at or now_utc()
    session.flush()
    fts.reindex_contact(session, contact)
    push_name = conv.ai_summary
    linked = list(session.scalars(select(Conversation).where(Conversation.wa_jid == conv.wa_jid)))
    for c in linked:
        c.company_id = company.id
        c.contact_id = contact.id
        c.contact_channel_id = channel.id if channel else c.contact_channel_id
        if push_name and c.ai_summary == push_name:
            c.ai_summary = None  # the push name now lives in the contact's name
        c.updated_by = ctx.user_id
        session.flush()
        for m in session.scalars(select(Message).where(Message.conversation_id == c.id)):
            add_message_activity(session, c, m, actor_user_id=m.sent_by_user_id)
        _publish(session, c)
    audit.record_ctx(
        session,
        ctx,
        "conversation.attach",
        "conversation",
        conv.id,
        None,
        {"company_id": company.id, "contact_id": contact.id, "channel_id": channel.id if channel else None},
    )
    hub.publish_after_commit(session, "contact.updated", {"id": contact.id, "company_id": company.id})
    return conv


def read_targets(session: Session, conversation_id: str) -> dict[str, Any]:
    conv = get_conversation(session, conversation_id)
    n = max(conv.unread_count or 0, 1)
    ids = list(
        session.scalars(
            select(Message.wa_message_id)
            .where(
                Message.conversation_id == conv.id,
                Message.direction.in_(INBOUND_VALUES),
                Message.wa_message_id.is_not(None),
            )
            .order_by(Message.occurred_at.desc())
            .limit(min(n, 50))
        )
    )
    return {"account_id": conv.wa_account_id, "jid": conv.wa_jid, "ids": ids}


def mark_read_local(session: Session, ctx: Ctx, conversation_id: str) -> Conversation:
    conv = get_conversation(session, conversation_id)
    conv.unread_count = 0
    conv.updated_by = ctx.user_id
    _publish(session, conv)
    return conv


def today_inbox(session: Session, now: datetime | None = None) -> dict[str, Any]:
    now = now or now_utc()
    policy = load_policy(session)
    waiting, _ = list_conversations(session, state=["replied"], unread=True, page_size=50)
    awaiting = int(
        session.scalar(select(func.count(Conversation.id)).where(Conversation.state == "awaiting_reply")) or 0
    )
    start, end = day_bounds(local_day(policy, now), policy.tz)
    scheduled = int(
        session.scalar(
            select(func.count(ScheduledSend.id)).where(
                ScheduledSend.status.in_(OPEN_SENDS),
                ScheduledSend.send_at >= start,
                ScheduledSend.send_at < end,
            )
        )
        or 0
    )
    sent = int(
        session.scalar(
            select(func.count(Message.id)).where(
                Message.direction.in_(OUTBOUND_VALUES),
                Message.status != "failed",
                Message.occurred_at >= start,
                Message.occurred_at < end,
            )
        )
        or 0
    )
    since = now - timedelta(days=7)
    first_out = dict(
        session.execute(
            select(Message.conversation_id, func.min(Message.occurred_at))
            .where(
                Message.direction.in_(OUTBOUND_VALUES),
                Message.status != "failed",
                Message.occurred_at >= since,
            )
            .group_by(Message.conversation_id)
        ).all()
    )
    replied = 0
    if first_out:
        last_in = dict(
            session.execute(
                select(Message.conversation_id, func.max(Message.occurred_at))
                .where(Message.conversation_id.in_(list(first_out)), Message.direction.in_(INBOUND_VALUES))
                .group_by(Message.conversation_id)
            ).all()
        )
        replied = sum(1 for cid, t in first_out.items() if last_in.get(cid) and last_in[cid] > t)
    return {
        "replies_waiting": waiting,
        "awaiting_count": awaiting,
        "scheduled_today": scheduled,
        "sent_today": sent,
        "reply_rate_7d": round(replied / len(first_out), 4) if first_out else None,
    }
