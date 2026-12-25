"""Campaign and sequence side effects of WhatsApp events (replies, opt-outs, receipts, connection loss).

``scheduled_sends.status``: ``scheduled`` (waiting) -> ``locked`` (being sent) -> ``sent`` | ``failed`` |
``cancelled``. ``pending`` (the enum's name for waiting) is accepted on read. ``held``: paused by a suspected
opt-out until the operator decides (``POST /api/conversations/{id}/opt-out`` cancels it,
``/release-hold`` resolves it as an ordinary reply or, with ``resume``, puts it back to ``scheduled``); a
held row is never picked by the dispatcher but counts as open (the campaign does not complete around it).
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.core.time import now_utc
from app.core.ws import hub
from app.models.campaigns import Campaign, CampaignRecipient, Enrollment, ScheduledSend, Template
from app.models.contacts import Contact, ContactChannel
from app.models.whatsapp import Conversation, Message
from app.services.notifications import notify

log = logging.getLogger("app.campaigns.effects")

SCHEDULED = ("scheduled", "pending")
HELD = "held"
UNSENT_SENDS = (*SCHEDULED, HELD)  # not gone out and not being sent: what a stop rule cancels
OPEN_SENDS = (*SCHEDULED, "locked", HELD)
HOLD_REASON = "suspected_opt_out"
HOLD_MESSAGE_AR = "موقوف مؤقتاً: طلب إلغاء محتمل بانتظار قرار المشغل"
SENT_STATES = ("sent", "delivered", "read")
NOT_SENT_STATES = ("pending", "approved", "scheduled")
RECIPIENT_RANK = {"sent": 1, "delivered": 2, "read": 3, "replied": 4, "opted_out": 5}
MESSAGE_TO_RECIPIENT = {"sent": "sent", "delivered": "delivered", "read": "read", "played": "read"}
REPLY_WINDOW = timedelta(days=30)

PAUSE_REASONS = {
    "manual": "إيقاف يدوي",
    "disconnected": "انقطع اتصال واتساب",
    "logged_out": "تم تسجيل الخروج من واتساب",
    "consecutive_failures": "فشل الإرسال عدة مرات متتالية",
    "gateway_unavailable": "بوابة واتساب غير متاحة",
}


# --------------------------------------------------------------------------------------------------------
# Progress / stats
# --------------------------------------------------------------------------------------------------------
def recipient_counts(session: Session, campaign_id: str) -> dict[str, int]:
    rows = session.execute(
        select(CampaignRecipient.status, func.count(CampaignRecipient.id))
        .where(CampaignRecipient.campaign_id == campaign_id)
        .group_by(CampaignRecipient.status)
    ).all()
    counts = {status: int(n) for status, n in rows}
    counts["total"] = sum(counts.values())
    return counts


def publish_progress(session: Session, campaign_id: str | None) -> None:
    if not campaign_id:
        return
    campaign = session.get(Campaign, campaign_id)
    if campaign is None:
        return
    session.flush()
    hub.publish_after_commit(
        session,
        "campaign.progress",
        {
            "campaign_id": campaign_id,
            "status": campaign.status,
            "counts": recipient_counts(session, campaign_id),
        },
    )


def bump_stats(campaign: Campaign, **changes: Any) -> None:
    stats = dict(campaign.stats_json or {})
    for key, value in changes.items():
        if isinstance(value, int) and not isinstance(value, bool) and key.endswith("_count"):
            stats[key] = int(stats.get(key, 0)) + value
        else:
            stats[key] = value
    campaign.stats_json = stats


def _template_reply(session: Session, template_id: str | None) -> None:
    if not template_id:
        return
    template = session.get(Template, template_id)
    if template is None:
        return
    template.replied_count = (template.replied_count or 0) + 1
    template.reply_rate = (
        round(template.replied_count / template.sent_count, 4) if template.sent_count else None
    )


def template_sent(session: Session, template_id: str | None) -> None:
    if not template_id:
        return
    template = session.get(Template, template_id)
    if template is None:
        return
    template.sent_count = (template.sent_count or 0) + 1
    template.reply_rate = round((template.replied_count or 0) / template.sent_count, 4)


# --------------------------------------------------------------------------------------------------------
# Matching recipients / enrollments of a person
# --------------------------------------------------------------------------------------------------------
def _person_filter(model: Any, contact_id: str | None, channel_id: str | None) -> Any:
    conds = []
    if channel_id:
        conds.append(model.contact_channel_id == channel_id)
    if contact_id:
        conds.append(model.contact_id == contact_id)
    return or_(*conds) if conds else None


def _cancel_sends(session: Session, stmt: Any, reason: str) -> int:
    rows = list(session.scalars(stmt))
    for ss in rows:
        ss.status = "cancelled"
        ss.locked_at = None
        ss.last_error = reason
    return len(rows)


def cancel_recipient_sends(session: Session, recipient_ids: list[str], reason: str) -> int:
    if not recipient_ids:
        return 0
    return _cancel_sends(
        session,
        select(ScheduledSend).where(
            ScheduledSend.recipient_id.in_(recipient_ids), ScheduledSend.status.in_(UNSENT_SENDS)
        ),
        reason,
    )


def cancel_enrollment_sends(session: Session, enrollment_ids: list[str], reason: str) -> int:
    if not enrollment_ids:
        return 0
    return _cancel_sends(
        session,
        select(ScheduledSend).where(
            ScheduledSend.enrollment_id.in_(enrollment_ids), ScheduledSend.status.in_(UNSENT_SENDS)
        ),
        reason,
    )


def _set_send_status(session: Session, stmt: Any, status: str, reason: str | None) -> int:
    rows = list(session.scalars(stmt))
    for ss in rows:
        ss.status = status
        ss.locked_at = None
        ss.last_error = reason
    return len(rows)


def stop_enrollments(
    session: Session, contact_id: str | None, channel_id: str | None, state: str, reason: str
) -> list[Enrollment]:
    cond = _person_filter(Enrollment, contact_id, channel_id)
    if cond is None:
        return []
    rows = list(session.scalars(select(Enrollment).where(cond, Enrollment.state.in_(("active", "paused")))))
    for e in rows:
        e.state = state
        e.stop_reason = reason
        e.next_run_at = None
    cancel_enrollment_sends(session, [e.id for e in rows], reason)
    return rows


def _add_reason(recipient: CampaignRecipient, code: str, level: str, message_ar: str) -> None:
    pf = dict(recipient.preflight_json or {})
    reasons = [r for r in pf.get("reasons", []) if isinstance(r, dict) and r.get("code") != code]
    reasons.append({"code": code, "level": level, "message_ar": message_ar})
    pf["reasons"] = reasons
    recipient.preflight_json = pf


def _drop_reason(recipient: CampaignRecipient, code: str) -> None:
    pf = dict(recipient.preflight_json or {})
    pf["reasons"] = [r for r in pf.get("reasons", []) if isinstance(r, dict) and r.get("code") != code]
    pf.pop("hold", None)
    recipient.preflight_json = pf


def is_held(recipient: CampaignRecipient | None) -> bool:
    return bool(recipient is not None and (recipient.preflight_json or {}).get("hold"))


def _recipients_of(
    session: Session, conv: Conversation | None, channel: ContactChannel | None, contact: Contact | None
) -> list[CampaignRecipient]:
    cond = _person_filter(CampaignRecipient, contact.id if contact else None, channel.id if channel else None)
    if cond is None and conv is not None and conv.id:
        cond = CampaignRecipient.message_id.in_(select(Message.id).where(Message.conversation_id == conv.id))
    return list(session.scalars(select(CampaignRecipient).where(cond))) if cond is not None else []


# --------------------------------------------------------------------------------------------------------
# Inbound reply and opt-out
# --------------------------------------------------------------------------------------------------------
def on_inbound(
    session: Session,
    conv: Conversation,
    channel: ContactChannel | None,
    contact: Contact | None,
    message: Message,
    previous_inbound_at: datetime | None,
    stop_reason: str = "reply",
    *,
    hold: bool = False,
) -> dict[str, int]:
    """A reply stops everything pending for that person (SPEC 6, stop rules) and counts as a reply.

    ``hold`` (a suspected opt-out): what is pending is paused instead (``held`` sends, paused enrollments)
    until the operator confirms the opt-out or releases the hold."""

    if hold:
        return _on_inbound_held(session, conv, channel, contact, message, previous_inbound_at)
    result = {"cancelled": 0, "replied": 0, "stopped": 0}
    _count_template_reply(session, conv, message, previous_inbound_at)
    touched: set[str] = set()
    for r in _recipients_of(session, conv, channel, contact):
        if r.status in SENT_STATES:
            if _mark_replied(session, r, message):
                result["replied"] += 1
                touched.add(r.campaign_id)
        elif r.status in NOT_SENT_STATES:
            r.status = "skipped"
            _drop_reason(r, "held")
            _add_reason(r, "replied", "red", "رد العميل قبل الإرسال")
            result["cancelled"] += cancel_recipient_sends(session, [r.id], "reply")
            touched.add(r.campaign_id)
    stopped = stop_enrollments(
        session,
        contact.id if contact else None,
        channel.id if channel else None,
        "stopped_reply",
        stop_reason,
    )
    result["stopped"] = len(stopped)
    for campaign_id in touched:
        campaign = session.get(Campaign, campaign_id)
        if campaign is not None:
            bump_stats(campaign, last_reply_at=message.occurred_at.isoformat())
        publish_progress(session, campaign_id)
    return result


def _count_template_reply(
    session: Session, conv: Conversation, message: Message, previous_inbound_at: datetime | None
) -> None:
    """Template performance: the first inbound after a templated outbound message counts as its reply."""

    last_out = session.scalars(
        select(Message)
        .where(
            Message.conversation_id == conv.id,
            Message.direction.in_(("outbound", "out")),
            Message.occurred_at <= message.occurred_at,
            Message.status != "failed",
        )
        .order_by(Message.occurred_at.desc())
        .limit(1)
    ).first()
    if last_out is not None and last_out.template_id:
        if previous_inbound_at is None or previous_inbound_at < last_out.occurred_at:
            _template_reply(session, last_out.template_id)


def _mark_replied(session: Session, r: CampaignRecipient, message: Message) -> bool:
    sent = session.get(Message, r.message_id) if r.message_id else None
    if sent is not None and sent.occurred_at < message.occurred_at - REPLY_WINDOW:
        return False  # an old campaign: this reply belongs to a newer conversation
    r.status = "replied"
    pf = dict(r.preflight_json or {})
    pf["replied_at"] = message.occurred_at.isoformat()
    r.preflight_json = pf
    return True


def _on_inbound_held(
    session: Session,
    conv: Conversation,
    channel: ContactChannel | None,
    contact: Contact | None,
    message: Message,
    previous_inbound_at: datetime | None,
) -> dict[str, int]:
    result = {"held": 0, "replied": 0, "paused": 0, "cancelled": 0, "stopped": 0}
    _count_template_reply(session, conv, message, previous_inbound_at)
    touched: set[str] = set()
    for r in _recipients_of(session, conv, channel, contact):
        if r.status in SENT_STATES:
            if _mark_replied(session, r, message):
                result["replied"] += 1
                touched.add(r.campaign_id)
        elif r.status in NOT_SENT_STATES:
            result["held"] += hold_recipient(session, r, message)
            touched.add(r.campaign_id)
    result["paused"] = len(hold_enrollments(session, contact, channel))
    for campaign_id in touched:
        campaign = session.get(Campaign, campaign_id)
        if campaign is not None:
            bump_stats(campaign, last_reply_at=message.occurred_at.isoformat())
        publish_progress(session, campaign_id)
    return result


def hold_recipient(session: Session, r: CampaignRecipient, message: Message | None = None) -> int:
    """Mark a not-yet-sent recipient as held and pause its waiting sends (``held``)."""

    pf = dict(r.preflight_json or {})
    pf["hold"] = {
        "reason": HOLD_REASON,
        "at": now_utc().isoformat(),
        "message_id": message.id if message is not None else None,
    }
    r.preflight_json = pf
    _add_reason(r, "held", "red", HOLD_MESSAGE_AR)
    return _set_send_status(
        session,
        select(ScheduledSend).where(ScheduledSend.recipient_id == r.id, ScheduledSend.status.in_(SCHEDULED)),
        HELD,
        HOLD_REASON,
    )


def hold_enrollments(
    session: Session, contact: Contact | None, channel: ContactChannel | None
) -> list[Enrollment]:
    cond = _person_filter(Enrollment, contact.id if contact else None, channel.id if channel else None)
    if cond is None:
        return []
    rows = list(session.scalars(select(Enrollment).where(cond, Enrollment.state == "active")))
    for e in rows:
        e.state, e.stop_reason = "paused", HOLD_REASON
        waiting = select(ScheduledSend).where(
            ScheduledSend.enrollment_id == e.id, ScheduledSend.status.in_(SCHEDULED)
        )
        _set_send_status(session, waiting, HELD, HOLD_REASON)
    return rows


def held_count(session: Session, contact: Contact | None, channel: ContactChannel | None) -> int:
    """Waiting sends of a person paused by a suspected opt-out."""

    conds = []
    contact_id, channel_id = (contact.id if contact else None), (channel.id if channel else None)
    recipients = _person_filter(CampaignRecipient, contact_id, channel_id)
    if recipients is not None:
        conds.append(ScheduledSend.recipient_id.in_(select(CampaignRecipient.id).where(recipients)))
    enrollments = _person_filter(Enrollment, contact_id, channel_id)
    if enrollments is not None:
        conds.append(ScheduledSend.enrollment_id.in_(select(Enrollment.id).where(enrollments)))
    if not conds:
        return 0
    return int(
        session.scalar(select(func.count(ScheduledSend.id)).where(or_(*conds), ScheduledSend.status == HELD))
        or 0
    )


def release_holds(
    session: Session,
    conv: Conversation | None,
    channel: ContactChannel | None,
    contact: Contact | None,
    *,
    resume: bool = False,
) -> dict[str, int]:
    """The operator decided a suspected opt-out is not one.

    Default: it was an ordinary reply, so the SPEC 6 stop rule applies now (held sends cancelled with reason
    ``reply``, the recipient ``skipped``, paused enrollments ``stopped_reply``). ``resume``: everything goes
    back to ``scheduled`` / ``active`` (the dispatcher's pre-flight still runs before each send)."""

    result = {"released": 0, "cancelled": 0, "resumed_enrollments": 0, "stopped": 0}
    touched: set[str] = set()
    for r in _recipients_of(session, conv, channel, contact):
        if not is_held(r):
            continue
        _drop_reason(r, "held")
        touched.add(r.campaign_id)
        stmt = select(ScheduledSend).where(ScheduledSend.recipient_id == r.id, ScheduledSend.status == HELD)
        if resume:
            result["released"] += _set_send_status(session, stmt, "scheduled", None)
        else:
            if r.status in NOT_SENT_STATES:
                r.status = "skipped"
                _add_reason(r, "replied", "red", "رد العميل قبل الإرسال")
            result["cancelled"] += _cancel_sends(session, stmt, "reply")
    cond = _person_filter(Enrollment, contact.id if contact else None, channel.id if channel else None)
    paused = (
        list(
            session.scalars(
                select(Enrollment).where(
                    cond, Enrollment.state == "paused", Enrollment.stop_reason == HOLD_REASON
                )
            )
        )
        if cond is not None
        else []
    )
    for e in paused:
        stmt = select(ScheduledSend).where(ScheduledSend.enrollment_id == e.id, ScheduledSend.status == HELD)
        if resume:
            e.state, e.stop_reason = "active", None
            result["released"] += _set_send_status(session, stmt, "scheduled", None)
            result["resumed_enrollments"] += 1
        else:
            e.state, e.stop_reason, e.next_run_at = "stopped_reply", "reply", None
            result["cancelled"] += _cancel_sends(session, stmt, "reply")
            result["stopped"] += 1
    for campaign_id in touched:
        publish_progress(session, campaign_id)
    return result


def on_opt_out(
    session: Session, conv: Conversation | None, channel: ContactChannel | None, contact: Contact | None
) -> dict[str, int]:
    result = {"recipients": 0, "stopped": 0}
    cond = _person_filter(CampaignRecipient, contact.id if contact else None, channel.id if channel else None)
    touched: set[str] = set()
    if cond is not None:
        for r in session.scalars(select(CampaignRecipient).where(cond)):
            if r.status in ("excluded", "failed", "opted_out"):
                if is_held(r):
                    _drop_reason(r, "held")
                    cancel_recipient_sends(session, [r.id], "opt_out")
                continue
            cancel_recipient_sends(session, [r.id], "opt_out")
            _drop_reason(r, "held")
            r.status = "opted_out"
            _add_reason(r, "opted_out", "red", "طلب إلغاء الاشتراك")
            result["recipients"] += 1
            touched.add(r.campaign_id)
    result["stopped"] = len(
        stop_enrollments(
            session,
            contact.id if contact else None,
            channel.id if channel else None,
            "stopped_reply",
            "opt_out",
        )
    )
    for campaign_id in touched:
        publish_progress(session, campaign_id)
    return result


def stop_for_opt_out(
    session: Session,
    *,
    contact: Contact | None = None,
    e164: str | None = None,
    jid: str | None = None,
) -> dict[str, int]:
    """The API/AI opt-out paths (contact opt-out, consent PATCH, ``POST /api/blocklist``, an accepted AI
    suggestion) have the same effects as the webhook path: waiting sends cancelled, recipients ``opted_out``,
    enrollments stopped -- for the contact and for every channel with that number or WhatsApp id."""

    total = {"recipients": 0, "stopped": 0}

    def add(res: dict[str, int]) -> None:
        for k in total:
            total[k] += res.get(k, 0)

    if contact is not None:
        add(on_opt_out(session, None, None, contact))
    conds = []
    if e164:
        conds.append(ContactChannel.value_e164 == e164)
    if jid:
        conds.append(ContactChannel.wa_jid == jid)
    if conds:
        for ch in session.scalars(select(ContactChannel).where(or_(*conds))):
            if contact is not None and ch.contact_id == contact.id:
                continue
            add(on_opt_out(session, None, ch, session.get(Contact, ch.contact_id) if ch.contact_id else None))
    return total


def on_contacted_elsewhere(
    session: Session, conv: Conversation, channel: ContactChannel | None, contact: Contact | None
) -> int:
    """The operator wrote to a scheduled recipient from the phone: the campaign opener must not follow."""

    cancelled = 0
    for r in _recipients_of(session, conv, channel, contact):
        if r.status != "scheduled":
            continue
        r.status = "skipped"
        _add_reason(r, "contacted_elsewhere", "red", "تواصل المشغل من الجوال قبل موعد الإرسال")
        cancelled += cancel_recipient_sends(session, [r.id], "contacted_elsewhere")
        publish_progress(session, r.campaign_id)
    return cancelled


# --------------------------------------------------------------------------------------------------------
# Receipts
# --------------------------------------------------------------------------------------------------------
def mirror_status(session: Session, message: Message, status: str, at: datetime, error: str | None) -> None:
    """Copy a message receipt to its campaign recipient and scheduled send (never downgrading)."""

    recipients = list(
        session.scalars(select(CampaignRecipient).where(CampaignRecipient.message_id == message.id))
    )
    for r in recipients:
        if status == "failed":
            if r.status in ("scheduled", "sent"):
                r.status = "failed"
                _add_reason(r, "send_failed", "red", f"فشل التسليم: {error or 'غير معروف'}")
        else:
            target = MESSAGE_TO_RECIPIENT.get(status)
            if target and r.status in RECIPIENT_RANK and RECIPIENT_RANK[target] > RECIPIENT_RANK[r.status]:
                r.status = target
            elif target and r.status == "scheduled":
                r.status = target
        publish_progress(session, r.campaign_id)
    raw = message.raw_json or {}
    ss_id = raw.get("scheduled_send_id")
    if status == "failed":
        sends = []
        if ss_id:
            ss = session.get(ScheduledSend, ss_id)
            sends = [ss] if ss is not None else []
        elif recipients:
            sends = list(
                session.scalars(
                    select(ScheduledSend).where(
                        ScheduledSend.recipient_id.in_([r.id for r in recipients]),
                        ScheduledSend.status == "sent",
                    )
                )
            )
        for ss in sends:
            ss.status = "failed"
            ss.last_error = f"delivery_failed: {error or ''}".strip()


def on_read(session: Session, conv: Conversation | None, message: Message, read_at: datetime) -> None:
    """Read receipt: sequences waiting on 'days after read' get their next run time."""

    if conv is None or not conv.contact_id:
        return
    from app.campaigns.sequences import compute_next_run, step_at

    rows = list(
        session.scalars(
            select(Enrollment).where(
                Enrollment.contact_id == conv.contact_id,
                Enrollment.state == "active",
                Enrollment.next_run_at.is_(None),
            )
        )
    )
    for e in rows:
        step = step_at(session, e.sequence_id, e.current_step)
        if step is None:
            continue
        if session.scalar(
            select(func.count(ScheduledSend.id)).where(
                ScheduledSend.enrollment_id == e.id, ScheduledSend.status.in_(OPEN_SENDS)
            )
        ):
            continue
        e.next_run_at = compute_next_run(session, e, step, read_at)


# --------------------------------------------------------------------------------------------------------
# Pausing
# --------------------------------------------------------------------------------------------------------
def campaign_account_ids(session: Session, campaign: Campaign) -> set[str]:
    ids = {str(a) for a in (campaign.wa_account_ids_json or []) if a}
    ids |= set(
        session.scalars(
            select(ScheduledSend.wa_account_id)
            .join(CampaignRecipient, CampaignRecipient.id == ScheduledSend.recipient_id)
            .where(CampaignRecipient.campaign_id == campaign.id, ScheduledSend.wa_account_id.is_not(None))
            .distinct()
        )
    )
    return ids


def pause_campaign(
    session: Session,
    campaign: Campaign,
    reason: str,
    detail: str | None = None,
    *,
    actor_user_id: str | None = None,
    notify_users: bool = True,
) -> bool:
    if campaign.status != "running":
        return False
    campaign.status = "paused"
    campaign.updated_by = actor_user_id or campaign.updated_by
    bump_stats(
        campaign,
        pause_reason=reason,
        pause_reason_ar=PAUSE_REASONS.get(reason, reason),
        pause_detail=detail,
        paused_at=now_utc().isoformat(),
    )
    if notify_users:
        body = PAUSE_REASONS.get(reason, reason) + (f" — {detail}" if detail else "")
        notify(
            session,
            None,
            "campaign.paused",
            f"توقفت الحملة مؤقتاً: {campaign.name}",
            body,
            f"/campaigns/{campaign.id}",
        )
    publish_progress(session, campaign.id)
    log.warning("campaign %s paused: %s %s", campaign.id, reason, detail or "")
    return True


def pause_campaigns_for_account(
    session: Session, account_id: str, reason: str, detail: str | None = None
) -> list[Campaign]:
    paused = []
    for campaign in session.scalars(select(Campaign).where(Campaign.status == "running")):
        if account_id in campaign_account_ids(session, campaign):
            if pause_campaign(session, campaign, reason, detail):
                paused.append(campaign)
    return paused


def remaining_sends(session: Session, campaign_id: str) -> int:
    return int(
        session.scalar(
            select(func.count(ScheduledSend.id))
            .join(CampaignRecipient, CampaignRecipient.id == ScheduledSend.recipient_id)
            .where(and_(CampaignRecipient.campaign_id == campaign_id, ScheduledSend.status.in_(OPEN_SENDS)))
        )
        or 0
    )
