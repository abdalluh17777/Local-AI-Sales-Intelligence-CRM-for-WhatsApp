"""Campaign and sequence dispatcher: one asyncio task in the API process, a tick every 20 s (SPEC 6).

Each tick:
1. materialises due sequence steps into ``scheduled_sends``;
2. reconciles rows locked for more than 10 minutes (see "Crash safety"), then picks due rows
   (``send_at <= now``, status ``scheduled``) ordered by ``send_at``, **one per account**, when: the campaign
   is ``running`` (or the enrollment ``active``), the account is ``connected``, the kill switch is off, now is
   inside business hours (rows more than 2 h late are re-spread forward), the account's min gap since its
   last outbound message of any kind has passed and its daily cap (warm-up) and the campaign's daily cap are
   not reached; the row is locked (``locked``);
3. re-runs the pre-flight (blocklist, opt-out, dedupe, still on WhatsApp; for sequence steps also the link
   rule and the proofreader), writes a ``queued`` placeholder message in the same transaction, re-checks the
   recipient right before the gateway call, sends with a typing delay and completes the message, activity,
   recipient and conversation (``awaiting_reply``, ``awaiting_until``);
4. failures: ``attempts + 1`` and retry after 2 then 10 minutes, then ``failed``;
   ``consecutive_failures_pause`` failures in a row on one account, or an unreachable gateway, pause the
   campaign with a notification; a send that timed out (504) is never resent -- the message is stored as
   ``unknown_delivery`` and settled by a later ``message.status``;
5. running campaigns without open sends become ``completed``;
6. every 10 minutes, conversations still ``awaiting_reply`` after ``awaiting_until`` get one task
   «متابعة مقترحة»; accounts stuck in ``connecting`` for 30 minutes raise one notification.

Crash safety: a ``locked`` row is never sent again blindly. At startup every ``locked`` row, and
during ticks every row locked for more than 10 minutes, is closed as ``sent`` with ``last_error =
unknown_after_restart``; its placeholder (or a new row) becomes a ``queued`` message flagged
``unknown_delivery`` that a later receipt settles, and the operator is notified to check the phone.

All state lives in the database, so a restart resumes where it stopped.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.campaigns import effects, preflight, sequences
from app.campaigns import service as campaigns_service
from app.campaigns.policy import (
    Policy,
    account_cap,
    campaign_sends_on_day,
    last_send_at,
    load_policy,
    local_day,
    sends_on_day,
    typing_ms,
)
from app.campaigns.render import build_context, contains_link, protected_values, render_text
from app.campaigns.templates import brand
from app.core.deps import Ctx
from app.core.errors import AppError, conflict, not_found
from app.core.time import ensure_utc, is_within_business_hours, now_utc
from app.models.campaigns import (
    Campaign,
    CampaignRecipient,
    Enrollment,
    ScheduledSend,
    SequenceStep,
    Template,
)
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.timeline import Task
from app.models.whatsapp import Conversation, Message, WaAccount
from app.services import audit
from app.services.notifications import notify
from app.wa import hooks
from app.wa.db import run_read, run_write
from app.wa.gateway import GatewayError, GatewaySendTimeout, GatewayUnavailable, get_client
from app.wa.sending import drop_placeholder, record_outbound, record_placeholder
from app.wa.service import OUTBOUND_VALUES, channel_jid, display_name, is_blocked
from app.wa.state import failures, in_flight
from app.wa.status import apply_pending

log = logging.getLogger("app.campaigns.dispatcher")

TICK_SECONDS = 20.0
INITIAL_DELAY_SECONDS = 20.0
FOLLOWUP_INTERVAL_SECONDS = 600.0
LOCK_STALE_SECONDS = 600
LATE_REPLAN_SECONDS = 7200
BACKOFF_SECONDS = (120, 600)
MAX_ATTEMPTS = 3
PROOFREAD_TIMEOUT_SECONDS = 180.0
FOLLOWUP_TASK_TITLE = "متابعة مقترحة"
UNKNOWN_AFTER_RESTART = "unknown_after_restart"
RED_PROOFREAD_PREFIXES = ("forbidden:", "internal_leak")

_state: dict[str, Any] = {"task": None, "last_followup": float("-inf")}


# --------------------------------------------------------------------------------------------------------
# Crash reconciliation (locked rows are never re-sent blindly)
# --------------------------------------------------------------------------------------------------------
def _message_for_send(session: Session, ss: ScheduledSend) -> Message | None:
    return session.scalars(
        select(Message)
        .where(
            Message.direction.in_(OUTBOUND_VALUES),
            func.json_extract(Message.raw_json, "$.scheduled_send_id") == ss.id,
        )
        .order_by(Message.occurred_at.desc())
        .limit(1)
    ).first()


def _render_step(
    session: Session, e: Enrollment, step: SequenceStep, template: Template
) -> tuple[Any, Any, str, list[str]]:
    """(variant, render result, seed, protected data values) of a sequence step -- the same weighted variant
    pick as campaigns; ``{{ ai_hook }}`` renders as an empty string (sequence steps have no AI hook)."""

    contact = session.get(Contact, e.contact_id) if e.contact_id else None
    company = session.get(Company, e.company_id) if e.company_id else None
    seed = f"{e.id}:{step.id}"
    variant = sequences.pick_variant(session, template.id, seed)
    context = build_context(company, contact, brand(session), "")
    result = render_text(variant.body if variant else template.body, context, seed)
    return variant, result, seed, protected_values(context, result.text)


def _prep_from_row(session: Session, ss: ScheduledSend, msg: Message | None) -> dict[str, Any] | None:
    """Rebuild what ``prepare`` returned for a row, from the database (crash reconciliation)."""

    base: dict[str, Any] = {
        "ss_id": ss.id,
        "account_id": ss.wa_account_id,
        "message_id": msg.id if msg is not None else None,
        "typing_ms": None,
    }
    conv = session.get(Conversation, msg.conversation_id) if msg is not None else None
    if ss.recipient_id:
        r = session.get(CampaignRecipient, ss.recipient_id)
        c = session.get(Campaign, r.campaign_id) if r else None
        if r is None or c is None:
            return None
        channel = session.get(ContactChannel, r.contact_channel_id) if r.contact_channel_id else None
        jid = channel_jid(channel) or (conv.wa_jid if conv else None)
        if not jid:
            return None
        return {
            **base,
            "kind": "campaign",
            "campaign_id": c.id,
            "recipient_id": r.id,
            "template_id": c.template_id,
            "variant_id": r.variant_id,
            "channel_id": r.contact_channel_id,
            "contact_id": r.contact_id,
            "jid": jid,
            "text": msg.body if msg is not None else r.rendered_text,
            "rendered_from": (r.preflight_json or {}).get("render"),
            "followup_days": load_policy(session, c).followup_after_send_days,
            "campaign_name": c.name,
        }
    e = session.get(Enrollment, ss.enrollment_id) if ss.enrollment_id else None
    step = session.get(SequenceStep, ss.sequence_step_id) if ss.sequence_step_id else None
    if e is None or step is None:
        return None
    channel = session.get(ContactChannel, e.contact_channel_id) if e.contact_channel_id else None
    jid = channel_jid(channel) or (conv.wa_jid if conv else None)
    if not jid:
        return None
    text = msg.body if msg is not None else None
    variant_id = msg.template_variant_id if msg is not None else None
    template = session.get(Template, step.template_id) if step.template_id else None
    if msg is None and template is not None:
        variant, result, _, _ = _render_step(session, e, step, template)
        text, variant_id = result.text, (variant.id if variant else None)
    return {
        **base,
        "kind": "sequence",
        "enrollment_id": e.id,
        "step_id": step.id,
        "template_id": step.template_id,
        "variant_id": variant_id,
        "channel_id": e.contact_channel_id,
        "contact_id": e.contact_id,
        "jid": jid,
        "text": text,
        "rendered_from": {
            "template_id": step.template_id,
            "variant_id": variant_id,
            "seed": f"{e.id}:{step.id}",
        },
        "followup_days": load_policy(session).followup_after_send_days,
        "campaign_name": None,
    }


def reconcile_locked(session: Session, now: datetime, *, stale_only: bool = True) -> int:
    """Close ``locked`` rows left by a crash (or stuck for 10 minutes) as sent-but-unknown, never resent."""

    stmt = select(ScheduledSend).where(ScheduledSend.status == "locked")
    if stale_only:
        stmt = stmt.where(ScheduledSend.locked_at < now - timedelta(seconds=LOCK_STALE_SECONDS))
    rows = list(session.scalars(stmt))
    names: list[str] = []
    for ss in rows:
        msg = _message_for_send(session, ss)
        prep = _prep_from_row(session, ss, msg)
        ss.locked_at = None
        ss.attempts = (ss.attempts or 0) + 1
        ss.last_error = UNKNOWN_AFTER_RESTART
        if prep is None:
            ss.status = "cancelled"
            continue
        ss.status = "sent"
        if msg is not None and msg.wa_message_id:
            continue  # the send was fully recorded; only the row status was left behind
        at = ensure_utc(msg.occurred_at) if msg is not None else ensure_utc(ss.send_at)
        stored, conv = _store_message(
            session,
            prep,
            at,
            wa_message_id=None,
            status="queued",
            error=UNKNOWN_AFTER_RESTART,
            raw={"unknown_delivery": True, "reconciled_at": now.isoformat()},
        )
        _after_send(session, prep, stored, conv, at)
        names.append(display_name(session, conv))
        log.warning("scheduled send %s was locked by a stopped process: closed as unknown delivery", ss.id)
    if names:
        notify(
            session,
            None,
            "campaign.unknown_delivery",
            "تحقق من آخر رسالة قبل التوقف",
            f"توقف الإرسال أثناء {len(names)} رسالة ولا يُعرف إن وصلت ({'، '.join(names[:5])}). "
            "لن تُعاد تلقائياً؛ راجع المحادثة على الجوال، وستتحدث الحالة عند وصول إشعار واتساب.",
            "/campaigns",
        )
    return len(rows)


# --------------------------------------------------------------------------------------------------------
# Picking due rows
# --------------------------------------------------------------------------------------------------------
def pick_due(session: Session, now: datetime) -> list[str]:
    reconcile_locked(session, now, stale_only=True)
    global_policy = load_policy(session)
    if global_policy.kill_switch:
        return []
    due = list(
        session.scalars(
            select(ScheduledSend)
            .where(ScheduledSend.status.in_(effects.SCHEDULED), ScheduledSend.send_at <= now)
            .order_by(ScheduledSend.send_at, ScheduledSend.id)
            .limit(500)
        )
    )
    taken: set[str] = set()
    replanned: set[str] = set()
    picked: list[str] = []
    for ss in due:
        if ss.status not in effects.SCHEDULED or ensure_utc(ss.send_at) > now:
            continue  # cancelled or moved forward by a re-plan earlier in this loop
        campaign: Campaign | None = None
        if ss.recipient_id:
            r = session.get(CampaignRecipient, ss.recipient_id)
            campaign = session.get(Campaign, r.campaign_id) if r else None
            if r is None or campaign is None:
                ss.status = "cancelled"
                continue
            if campaign.status != "running":
                continue
            policy = load_policy(session, campaign)
        elif ss.enrollment_id:
            e = session.get(Enrollment, ss.enrollment_id)
            if e is None or e.state != "active":
                ss.status = "cancelled"
                continue
            policy = global_policy
        else:
            ss.status = "cancelled"
            continue
        if not ss.wa_account_id or ss.wa_account_id in taken:
            continue
        account = session.get(WaAccount, ss.wa_account_id)
        if account is None or account.status != "connected":
            continue
        late = (now - ensure_utc(ss.send_at)).total_seconds() > LATE_REPLAN_SECONDS
        if late and campaign is not None and campaign.id not in replanned:
            campaigns_service.replan_overdue(session, campaign, now, late_seconds=LATE_REPLAN_SECONDS)
            replanned.add(campaign.id)
            continue
        if not is_within_business_hours(now, policy.business_hours):
            continue
        last = last_send_at(session, account.id)
        if last is not None and (now - ensure_utc(last)).total_seconds() < policy.min_gap_seconds:
            taken.add(account.id)
            continue
        day = local_day(policy, now)
        if sends_on_day(session, account.id, day, policy.tz) >= account_cap(policy, account, day):
            taken.add(account.id)
            continue
        if (
            campaign is not None
            and campaign.daily_cap
            and campaign_sends_on_day(session, campaign.id, day, policy.tz) >= campaign.daily_cap
        ):
            continue
        ss.status = "locked"
        ss.locked_at = now
        taken.add(account.id)
        picked.append(ss.id)
    return picked


# --------------------------------------------------------------------------------------------------------
# Preparing one send (pre-flight again, text, placeholder message)
# --------------------------------------------------------------------------------------------------------
def _skip(ss: ScheduledSend, status: str, reason: str) -> dict[str, Any]:
    ss.status = status
    ss.locked_at = None
    ss.last_error = reason
    return {"skip": reason, "scheduled_send_id": ss.id}


def _with_placeholder(session: Session, prep: dict[str, Any], now: datetime) -> dict[str, Any]:
    """Write the ``queued`` placeholder in the transaction that prepared the send."""

    channel = session.get(ContactChannel, prep["channel_id"]) if prep.get("channel_id") else None
    if not prep.get("jid"):
        return prep
    msg = record_placeholder(
        session,
        account_id=prep["account_id"],
        jid=prep["jid"],
        channel=channel,
        text=prep["text"],
        at=now,
        campaign_id=prep.get("campaign_id"),
        template_id=prep.get("template_id"),
        variant_id=prep.get("variant_id"),
        sequence_step_id=prep.get("step_id"),
        rendered_from=prep.get("rendered_from"),
        raw={"scheduled_send_id": prep["ss_id"], "typing_ms": prep.get("typing_ms")},
    )
    prep["message_id"] = msg.id
    return prep


def _block_step(
    session: Session, ss: ScheduledSend, e: Enrollment, code: str, title: str, detail: str
) -> dict[str, Any]:
    """A red sequence step: cancelled, the enrollment paused for the operator, a notification."""

    e.state, e.stop_reason, e.next_run_at = "paused", code, None
    notify(session, None, "sequence.paused", title, detail[:500], "/sequences")
    return _skip(ss, "cancelled", code)


def _other_sequence_recently(
    session: Session, e: Enrollment, company_id: str | None, jid: str | None, policy: Policy, now: datetime
) -> bool:
    """Dedupe for a sequence step: another sequence wrote to this number/company within ``dedupe_days``
    (the campaign a sequence follows up and this sequence's own steps do not count)."""

    if policy.dedupe_days <= 0 or (not company_id and not jid):
        return False
    conds = []
    if company_id:
        conds.append(Conversation.company_id == company_id)
    if jid:
        conds.append(Conversation.wa_jid == jid)
    own_steps = select(SequenceStep.id).where(SequenceStep.sequence_id == e.sequence_id)
    return bool(
        session.scalar(
            select(func.count(Message.id))
            .join(Conversation, Conversation.id == Message.conversation_id)
            .where(
                or_(*conds),
                Message.direction.in_(OUTBOUND_VALUES),
                Message.status != "failed",
                Message.sequence_step_id.is_not(None),
                Message.sequence_step_id.not_in(own_steps),
                Message.occurred_at >= now - timedelta(days=policy.dedupe_days),
            )
        )
    )


def prepare(session: Session, ss_id: str, now: datetime) -> dict[str, Any]:
    ss = session.get(ScheduledSend, ss_id)
    if ss is None or ss.status != "locked":
        return {"skip": "not_locked", "scheduled_send_id": ss_id}
    base = {"ss_id": ss.id, "account_id": ss.wa_account_id}
    if ss.recipient_id:
        r = session.get(CampaignRecipient, ss.recipient_id)
        c = session.get(Campaign, r.campaign_id) if r else None
        if r is None or c is None:
            return _skip(ss, "cancelled", "missing_recipient")
        if effects.is_held(r):
            return _skip(ss, effects.HELD, effects.HOLD_REASON)  # a suspected opt-out waits for the operator
        if r.status != "scheduled":
            return _skip(ss, "cancelled", f"recipient_{r.status}")
        policy = load_policy(session, c)
        reasons = preflight.recipient_reasons(session, c, r, policy, check_text=False, now=now)
        if not (r.rendered_text or "").strip():
            reasons.append(preflight.reason("empty_text"))
        blocking = [x for x in reasons if x["level"] == "red"]
        if blocking:
            codes = [x["code"] for x in blocking]
            r.status = "opted_out" if {"opted_out", "blocklisted"} & set(codes) else "skipped"
            pf = dict(r.preflight_json or {})
            pf.update({"color": "red", "reasons": reasons, "dispatch_blocked": codes})
            r.preflight_json = pf
            effects.publish_progress(session, c.id)
            return _skip(ss, "cancelled", "preflight:" + ",".join(codes))
        channel = session.get(ContactChannel, r.contact_channel_id)
        prep = {
            **base,
            "kind": "campaign",
            "campaign_id": c.id,
            "recipient_id": r.id,
            "template_id": c.template_id,
            "variant_id": r.variant_id,
            "channel_id": r.contact_channel_id,
            "contact_id": r.contact_id,
            "company_name": session.get(Company, r.company_id).name if r.company_id else None,
            "jid": channel_jid(channel),
            "text": r.rendered_text,
            "rendered_from": (r.preflight_json or {}).get("render"),
            "typing_ms": typing_ms(policy),
            "followup_days": policy.followup_after_send_days,
            "campaign_name": c.name,
        }
        return _with_placeholder(session, prep, now)
    e = session.get(Enrollment, ss.enrollment_id) if ss.enrollment_id else None
    if e is not None and e.state == "paused" and e.stop_reason == effects.HOLD_REASON:
        return _skip(ss, effects.HELD, effects.HOLD_REASON)
    if e is None or e.state != "active":
        return _skip(ss, "cancelled", "enrollment_inactive")
    step = session.get(SequenceStep, ss.sequence_step_id) if ss.sequence_step_id else None
    template = session.get(Template, step.template_id) if step and step.template_id else None
    if step is None or template is None:
        e.state, e.stop_reason, e.next_run_at = "paused", "missing_template", None
        return _skip(ss, "failed", "missing_template")
    channel = session.get(ContactChannel, e.contact_channel_id) if e.contact_channel_id else None
    contact = session.get(Contact, e.contact_id) if e.contact_id else None
    company = session.get(Company, e.company_id) if e.company_id else None
    jid = channel_jid(channel)
    if channel is None or jid is None or channel.wa_exists is False:
        e.state, e.stop_reason, e.next_run_at = "stopped_manual", "no_whatsapp", None
        return _skip(ss, "cancelled", "no_whatsapp")
    if (contact is not None and contact.consent_status == "opted_out") or is_blocked(
        session, channel.value_e164, jid
    ):
        e.state, e.stop_reason, e.next_run_at = "stopped_reply", "opt_out", None
        return _skip(ss, "cancelled", "opted_out")
    variant, result, seed, protected = _render_step(session, e, step, template)
    if not result.ok:
        e.state, e.stop_reason, e.next_run_at = "paused", "render_failed", None
        notify(
            session,
            None,
            "sequence.paused",
            "توقف تسلسل: متغيرات ناقصة",
            ", ".join(result.missing_variables) or "خطأ في القالب",
            "/sequences",
        )
        return _skip(ss, "failed", "render_failed:" + ",".join(result.missing_variables))
    policy = load_policy(session)
    name = company.name if company else (contact.full_name if contact else "")
    # enrolling approved the templates, but each step still passes the campaign rules
    first_contact = sequences.last_outbound(session, e.contact_id, e.contact_channel_id) is None
    if policy.no_links_first and first_contact and contains_link(result.text):
        return _block_step(
            session,
            ss,
            e,
            "link_not_allowed",
            "توقف تسلسل: رابط في رسالة أولى",
            f"{name}: أزل الرابط من القالب",
        )
    if _other_sequence_recently(session, e, e.company_id, jid, policy, now):
        return _block_step(
            session,
            ss,
            e,
            "recent_contact",
            "توقف تسلسل: تواصل حديث من تسلسل آخر",
            f"{name}: وصلته رسالة من تسلسل آخر خلال {policy.dedupe_days} يوماً",
        )
    prep = {
        **base,
        "kind": "sequence",
        "enrollment_id": e.id,
        "step_id": step.id,
        "template_id": template.id,
        "variant_id": variant.id if variant else None,
        "channel_id": channel.id,
        "contact_id": e.contact_id,
        "company_name": company.name if company else None,
        "jid": jid,
        "text": result.text,
        "protected": protected,
        "rendered_from": {
            "template_id": template.id,
            "variant_id": variant.id if variant else None,
            "seed": seed,
        },
        "typing_ms": typing_ms(policy),
        "followup_days": policy.followup_after_send_days,
        "campaign_name": None,
    }
    return _with_placeholder(session, prep, now)


# --------------------------------------------------------------------------------------------------------
# Re-check right before the gateway call, sequence proofreading
# --------------------------------------------------------------------------------------------------------
def still_sendable(session: Session, prep: dict[str, Any]) -> tuple[str, str] | None:
    """``None`` when the send may go out now; else ``(action, reason)`` with action ``cancel`` / ``release`` /
    ``hold``. A reply, an opt-out or a pause that landed after ``prepare`` stops the send here."""

    ss = session.get(ScheduledSend, prep["ss_id"])
    if ss is None or ss.status != "locked":
        return "gone", f"row_{ss.status if ss is not None else 'missing'}"
    if load_policy(session).kill_switch:
        return "release", "kill_switch"
    if prep["kind"] == "campaign":
        r = session.get(CampaignRecipient, prep["recipient_id"])
        c = session.get(Campaign, prep["campaign_id"])
        if r is None or c is None:
            return "cancel", "missing_recipient"
        if effects.is_held(r):
            return "hold", effects.HOLD_REASON
        if r.status != "scheduled":
            return "cancel", f"recipient_{r.status}"
        if c.status != "running":
            return "release", f"campaign_{c.status}"
    else:
        e = session.get(Enrollment, prep["enrollment_id"])
        if e is not None and e.state == "paused" and e.stop_reason == effects.HOLD_REASON:
            return "hold", effects.HOLD_REASON
        if e is None or e.state != "active":
            return "cancel", "enrollment_inactive"
    channel = session.get(ContactChannel, prep["channel_id"]) if prep.get("channel_id") else None
    if is_blocked(session, channel.value_e164 if channel else None, prep["jid"]):
        return "cancel", "blocklisted"
    return None


def _drop_placeholder(session: Session, prep: dict[str, Any]) -> None:
    drop_placeholder(session, prep.get("message_id"))


def abort_prepared(session: Session, prep: dict[str, Any], action: str, reason: str) -> dict[str, Any]:
    """Nothing was sent: remove the placeholder and put the row where the re-check says."""

    _drop_placeholder(session, prep)
    ss = session.get(ScheduledSend, prep["ss_id"])
    if ss is None or ss.status != "locked":
        return {"skip": reason, "scheduled_send_id": prep["ss_id"]}
    if action == "release":
        return {**_skip(ss, "scheduled", f"released: {reason}"), "released": True}
    if action == "hold":
        return _skip(ss, effects.HELD, effects.HOLD_REASON)
    if reason == "blocklisted" and prep.get("recipient_id"):
        r = session.get(CampaignRecipient, prep["recipient_id"])
        if r is not None and r.status == "scheduled":
            r.status = "opted_out"
            effects.publish_progress(session, r.campaign_id)
    return _skip(ss, "cancelled", f"recheck: {reason}")


async def proofread_step(prep: dict[str, Any]) -> list[str] | None:
    """Proofread a sequence step when a proofreader is available. Returns the red flags (forbidden phrase,
    internal information) or None; proofreading suggestions (yellow) never stop the send."""

    if not hooks.has_proofreader() or not prep.get("text"):
        return None
    try:
        result = await asyncio.wait_for(
            preflight.proofread_unlocked(prep["text"], prep.get("protected")), PROOFREAD_TIMEOUT_SECONDS
        )
    except Exception:  # noqa: BLE001 - no proofreader answer: the step still goes out
        log.warning("proofreading sequence step %s failed; sending without it", prep.get("ss_id"))
        return None
    if not result:
        return None
    flags = [str(f) for f in result.get("flags") or []]
    prep["proofread"] = {
        "changes": len(result.get("changes") or []),
        "tone_flags": list(result.get("tone_flags") or [])[:10],
        "flags": flags[:10],
        "job_id": result.get("job_id"),
    }
    red = [f for f in flags if f.startswith(RED_PROOFREAD_PREFIXES)]
    return red or None


def block_proofread(session: Session, prep: dict[str, Any], red: list[str]) -> dict[str, Any]:
    _drop_placeholder(session, prep)
    ss = session.get(ScheduledSend, prep["ss_id"])
    e = session.get(Enrollment, prep["enrollment_id"])
    if ss is None or ss.status != "locked" or e is None:
        return {"skip": "proofread_red", "scheduled_send_id": prep["ss_id"]}
    detail = "، ".join(f.split(":", 1)[-1] for f in red)
    return _block_step(
        session,
        ss,
        e,
        "proofread_red",
        "توقف تسلسل: التدقيق رفض نص الخطوة",
        f"{prep.get('company_name') or ''}: {detail}",
    )


# --------------------------------------------------------------------------------------------------------
# Recording results
# --------------------------------------------------------------------------------------------------------
def _store_message(
    session: Session,
    prep: dict[str, Any],
    sent_at: datetime,
    *,
    wa_message_id: str | None,
    status: str,
    error: str | None = None,
    raw: dict[str, Any] | None = None,
) -> Any:
    channel = session.get(ContactChannel, prep["channel_id"]) if prep.get("channel_id") else None
    placeholder = session.get(Message, prep["message_id"]) if prep.get("message_id") else None
    summary = (
        f"إرسال حملة: {prep['campaign_name']}" if prep["kind"] == "campaign" else "رسالة متابعة من تسلسل"
    )
    extra = {"proofread": prep["proofread"]} if prep.get("proofread") else {}
    msg, conv = record_outbound(
        session,
        account_id=prep["account_id"],
        jid=prep["jid"],
        channel=channel,
        text=prep["text"],
        wa_message_id=wa_message_id,
        status=status,
        sent_at=sent_at,
        campaign_id=prep.get("campaign_id"),
        template_id=prep.get("template_id"),
        variant_id=prep.get("variant_id"),
        sequence_step_id=prep.get("step_id"),
        rendered_from=prep.get("rendered_from"),
        raw={"scheduled_send_id": prep["ss_id"], "typing_ms": prep.get("typing_ms"), **extra, **(raw or {})},
        error=error,
        activity_kind="campaign_send",
        activity_summary=summary,
        message=placeholder,
    )
    return msg, conv


def _after_send(
    session: Session, prep: dict[str, Any], msg: Any, conv: Conversation, sent_at: datetime
) -> None:
    if conv.state in ("new", "awaiting_reply", "closed"):
        conv.state = "awaiting_reply"
        conv.awaiting_until = sent_at + timedelta(days=prep["followup_days"])
    effects.template_sent(session, prep.get("template_id"))
    if prep["kind"] == "campaign":
        r = session.get(CampaignRecipient, prep["recipient_id"])
        if r is not None:
            r.message_id = msg.id
            if r.status == "scheduled":
                r.status = "sent"
            elif r.status == "skipped" and any(
                x.get("code") == "replied" for x in (r.preflight_json or {}).get("reasons", [])
            ):
                # the reply landed while this message was being sent: it went out and they did reply
                r.status = "replied"
                effects._add_reason(r, "sent_during_reply", "yellow", "أُرسلت الرسالة أثناء وصول رد العميل")
        c = session.get(Campaign, prep["campaign_id"])
        if c is not None:
            effects.bump_stats(c, sent_count=1, last_sent_at=sent_at.isoformat(), consecutive_failures=0)
        sequences.on_campaign_send(session, prep.get("contact_id"), prep.get("channel_id"), sent_at)
        effects.publish_progress(session, prep["campaign_id"])
    else:
        e = session.get(Enrollment, prep["enrollment_id"])
        if e is not None and e.state == "active":
            sequences.on_step_sent(session, e, sent_at)


def _reconciled(ss: ScheduledSend | None) -> bool:
    return ss is not None and ss.status == "sent" and ss.last_error == UNKNOWN_AFTER_RESTART


def record_success(session: Session, prep: dict[str, Any], result: dict[str, Any], sent_at: datetime) -> dict:
    ss = session.get(ScheduledSend, prep["ss_id"])
    if _reconciled(ss):
        # closed as unknown by the stale-lock reconciliation while this send was still running: settle it
        msg = session.get(Message, prep["message_id"]) if prep.get("message_id") else None
        if msg is not None and msg.wa_message_id is None and result.get("wa_message_id"):
            msg.wa_message_id = result["wa_message_id"]
            msg.status, msg.error = "sent", None
            msg.raw_json = {**(msg.raw_json or {}), "unknown_delivery": False}
            apply_pending(session, msg)
        assert ss is not None
        ss.last_error = None
        return {"sent": True, "scheduled_send_id": prep["ss_id"], "late": True}
    if ss is not None:
        ss.status = "sent"
        ss.locked_at = None
        ss.attempts = (ss.attempts or 0) + 1
        ss.last_error = None
    msg, conv = _store_message(
        session,
        prep,
        sent_at,
        wa_message_id=result.get("wa_message_id"),
        status="sent",
        raw={"gateway_timestamp": result.get("timestamp")},
    )
    _after_send(session, prep, msg, conv, sent_at)
    failures.reset(prep["account_id"])
    apply_pending(session, msg)
    return {
        "sent": True,
        "scheduled_send_id": prep["ss_id"],
        "message_id": msg.id,
        "wa_message_id": msg.wa_message_id,
    }


def record_unknown(session: Session, prep: dict[str, Any], sent_at: datetime) -> dict:
    ss = session.get(ScheduledSend, prep["ss_id"])
    if _reconciled(ss):
        return {"sent": None, "unknown_delivery": True, "scheduled_send_id": prep["ss_id"]}
    if ss is not None:
        ss.status = "sent"
        ss.locked_at = None
        ss.attempts = (ss.attempts or 0) + 1
        ss.last_error = "unknown_delivery"
    msg, conv = _store_message(
        session,
        prep,
        sent_at,
        wa_message_id=None,
        status="queued",
        error="send_timeout",
        raw={"unknown_delivery": True},
    )
    _after_send(session, prep, msg, conv, sent_at)
    return {"sent": None, "unknown_delivery": True, "scheduled_send_id": prep["ss_id"], "message_id": msg.id}


def _campaign_of(session: Session, prep: dict[str, Any]) -> Campaign | None:
    return session.get(Campaign, prep["campaign_id"]) if prep.get("campaign_id") else None


def record_failure(session: Session, prep: dict[str, Any], code: str, detail: str, now: datetime) -> dict:
    ss = session.get(ScheduledSend, prep["ss_id"])
    if _reconciled(ss):
        # the gateway refused after the row had been closed as unknown: the message did not go out
        msg = session.get(Message, prep["message_id"]) if prep.get("message_id") else None
        if msg is not None and msg.wa_message_id is None:
            msg.status, msg.error = "failed", f"{code}: {detail}"[:500]
        return {"sent": False, "error": code, "final": True, "scheduled_send_id": prep["ss_id"]}
    final = False
    if ss is not None:
        ss.attempts = (ss.attempts or 0) + 1
        ss.locked_at = None
        ss.last_error = f"{code}: {detail}"[:500]
        if ss.attempts >= MAX_ATTEMPTS:
            final = True
            ss.status = "failed"
        else:
            ss.status = "scheduled"
            ss.send_at = now + timedelta(seconds=BACKOFF_SECONDS[min(ss.attempts, len(BACKOFF_SECONDS)) - 1])
    campaign = _campaign_of(session, prep)
    if final:
        msg, _ = _store_message(
            session, prep, now, wa_message_id=None, status="failed", error=f"{code}: {detail}"[:500]
        )
        if prep["kind"] == "campaign":
            r = session.get(CampaignRecipient, prep["recipient_id"])
            if r is not None:
                r.status = "failed"
                r.message_id = msg.id
                pf = dict(r.preflight_json or {})
                pf["send_error"] = f"{code}: {detail}"[:300]
                r.preflight_json = pf
        else:
            e = session.get(Enrollment, prep["enrollment_id"])
            if e is not None:
                e.state, e.stop_reason, e.next_run_at = "paused", "send_failed", None
    else:
        _drop_placeholder(session, prep)  # nothing went out; the retry writes its own placeholder
    count = failures.record(prep["account_id"])
    policy = load_policy(session, campaign)
    if campaign is not None:
        effects.bump_stats(campaign, consecutive_failures=count, last_failure=f"{code}: {detail}"[:300])
        effects.publish_progress(session, campaign.id)
    if count >= policy.consecutive_failures_pause:
        effects.pause_campaigns_for_account(
            session, prep["account_id"], "consecutive_failures", f"{count} إخفاقات متتالية"
        )
    return {
        "sent": False,
        "error": code,
        "final": final,
        "consecutive_failures": count,
        "scheduled_send_id": prep["ss_id"],
    }


def record_unavailable(session: Session, prep: dict[str, Any], detail: str) -> dict:
    ss = session.get(ScheduledSend, prep["ss_id"])
    _drop_placeholder(session, prep)
    if ss is not None and ss.status == "locked":
        ss.status = "scheduled"
        ss.locked_at = None
        ss.last_error = f"gateway_unavailable: {detail}"[:500]
    campaign = _campaign_of(session, prep)
    if campaign is not None:
        effects.pause_campaign(session, campaign, "gateway_unavailable", detail[:200] if detail else None)
    return {"sent": False, "error": "gateway_unavailable", "scheduled_send_id": prep["ss_id"]}


def release_after_error(
    session: Session, ss_id: str, error: str, now: datetime, *, transient: bool = False
) -> dict:
    """An error before the gateway call (nothing was sent): retry later. A transient database error does not
    count as an attempt; anything else does, and the third one fails the row like a send failure."""

    ss = session.get(ScheduledSend, ss_id)
    if ss is None:
        return {"skip": "missing", "scheduled_send_id": ss_id}
    ss.locked_at = None
    ss.last_error = f"internal: {error}"[:500]
    if transient:
        ss.status = "scheduled"
        return {"sent": False, "error": "db_busy", "scheduled_send_id": ss_id}
    ss.attempts = (ss.attempts or 0) + 1
    if ss.attempts >= MAX_ATTEMPTS:
        ss.status = "failed"
        if ss.recipient_id:
            r = session.get(CampaignRecipient, ss.recipient_id)
            if r is not None and r.status == "scheduled":
                r.status = "failed"
                effects.publish_progress(session, r.campaign_id)
        if ss.enrollment_id:
            e = session.get(Enrollment, ss.enrollment_id)
            if e is not None and e.state == "active":
                e.state, e.stop_reason, e.next_run_at = "paused", "send_failed", None
                notify(
                    session,
                    None,
                    "sequence.paused",
                    "توقف تسلسل: تعذر تجهيز الرسالة",
                    error[:200],
                    "/sequences",
                )
    else:
        ss.status = "scheduled"
        ss.send_at = now + timedelta(seconds=BACKOFF_SECONDS[min(ss.attempts, len(BACKOFF_SECONDS)) - 1])
    return {"sent": False, "error": "internal", "scheduled_send_id": ss_id}


# --------------------------------------------------------------------------------------------------------
# Executing
# --------------------------------------------------------------------------------------------------------
async def execute(ss_id: str, now: datetime | None = None) -> dict[str, Any]:
    """Send one locked scheduled send. ``now`` (tests) fixes the clock; else real time is used."""

    clock = (lambda: now) if now is not None else now_utc
    try:
        prep = await run_write(prepare, ss_id, clock())
    except Exception as exc:  # noqa: BLE001 - nothing was sent: release the row with a backoff
        log.exception("preparing scheduled send %s failed", ss_id)
        transient = isinstance(exc, OperationalError)
        return await run_write(
            release_after_error, ss_id, f"{type(exc).__name__}: {exc}", clock(), transient=transient
        )
    if "skip" in prep:
        return prep
    if not prep.get("jid"):
        return await run_write(record_failure, prep, "no_jid", "لا يوجد معرف واتساب للرقم", clock())
    if prep["kind"] == "sequence":
        red = await proofread_step(prep)
        if red:
            return await run_write(block_proofread, prep, red)
    client = get_client()
    in_flight.add(prep["jid"])
    try:
        try:
            async with client.send_lock(prep["account_id"]):
                verdict = await run_read(still_sendable, prep)
                if verdict is not None:
                    return await run_write(abort_prepared, prep, *verdict)
                result = await client.send(
                    prep["account_id"], prep["jid"], text=prep["text"], typing_ms=prep["typing_ms"]
                )
        except GatewaySendTimeout:
            return await _record_sent(record_unknown, prep, clock())
        except GatewayUnavailable as exc:
            return await run_write(record_unavailable, prep, str(exc.detail or ""))
        except GatewayError as exc:
            detail = (exc.detail or {}).get("message") if isinstance(exc.detail, dict) else None
            return await run_write(record_failure, prep, exc.code, detail or exc.message_ar, clock())
        except Exception as exc:  # noqa: BLE001 - unexpected: count it like a failure, never crash the loop
            log.exception("send failed unexpectedly")
            return await run_write(record_failure, prep, "internal", str(exc)[:200], clock())
        return await _record_sent(record_success, prep, result or {}, clock())
    finally:
        in_flight.discard(prep["jid"])


async def _record_sent(fn: Any, prep: dict[str, Any], *args: Any) -> dict[str, Any]:
    """Store a send the gateway accepted (or may have); if storing fails the row is still closed as sent."""

    try:
        return await run_write(fn, prep, *args)
    except Exception as exc:  # noqa: BLE001
        log.exception("recording sent message for scheduled send %s failed", prep["ss_id"])
        result = args[0] if args and isinstance(args[0], dict) else {}
        return await run_write(
            mark_sent_unrecorded, prep, f"{type(exc).__name__}: {exc}", result.get("wa_message_id")
        )


def mark_sent_unrecorded(
    session: Session, prep: dict[str, Any], error: str, wa_message_id: str | None = None
) -> dict:
    """The gateway accepted the message but storing it failed: never let the row be sent again. The
    placeholder keeps the trace (with the WhatsApp id when known, else ``unknown_delivery`` for a later
    receipt)."""

    ss = session.get(ScheduledSend, prep["ss_id"])
    if ss is not None:
        ss.status = "sent"
        ss.locked_at = None
        ss.attempts = (ss.attempts or 0) + 1
        ss.last_error = f"record_failed: {error}"[:500]
    msg = session.get(Message, prep["message_id"]) if prep.get("message_id") else None
    if msg is not None:
        raw = {k: v for k, v in (msg.raw_json or {}).items() if k != "placeholder"}
        if wa_message_id:
            msg.wa_message_id, msg.status = wa_message_id, "sent"
        else:
            raw["unknown_delivery"] = True
        raw["record_failed"] = True
        msg.raw_json = raw
    if prep.get("recipient_id"):
        r = session.get(CampaignRecipient, prep["recipient_id"])
        if r is not None and r.status == "scheduled":
            r.status = "sent"
            if msg is not None:
                r.message_id = msg.id
    if prep.get("enrollment_id"):
        e = session.get(Enrollment, prep["enrollment_id"])
        if e is not None and e.state == "active":
            e.state, e.stop_reason, e.next_run_at = "paused", "record_failed", None
    return {"sent": True, "record_failed": True, "scheduled_send_id": prep["ss_id"]}


def complete_campaigns(session: Session) -> int:
    done = 0
    for c in session.scalars(select(Campaign).where(Campaign.status == "running")):
        if campaigns_service.complete_if_done(session, c):
            done += 1
    return done


def materialise(session: Session, now: datetime) -> int:
    return sequences.materialise_due(session, now, load_policy(session).business_hours)


def followups(session: Session, now: datetime) -> int:
    """One «متابعة مقترحة» task per waiting period for conversations still unanswered after awaiting_until."""

    created = 0
    rows = list(
        session.scalars(
            select(Conversation)
            .where(
                Conversation.state == "awaiting_reply",
                Conversation.awaiting_until.is_not(None),
                Conversation.awaiting_until <= now,
            )
            .limit(200)
        )
    )
    for conv in rows:
        conv.awaiting_until = None  # marker: suggested once for this waiting period
        if not conv.company_id and not conv.contact_id:
            continue
        exists = session.scalar(
            select(Task.id)
            .where(
                Task.kind == "followup",
                Task.title == FOLLOWUP_TASK_TITLE,
                Task.status == "open",
                Task.company_id == conv.company_id,
                Task.contact_id == conv.contact_id if conv.contact_id else Task.contact_id.is_(None),
            )
            .limit(1)
        )
        if exists:
            continue
        name = display_name(session, conv)
        session.add(
            Task(
                title=FOLLOWUP_TASK_TITLE,
                description=(
                    f"لم يصل رد من {name} على آخر رسالة واتساب. راجع المحادثة وجهّز رسالة متابعة.\n"
                    f"/inbox/{conv.id}"
                ),
                due_at=now,
                priority="medium",
                status="open",
                kind="followup",
                company_id=conv.company_id,
                contact_id=conv.contact_id,
                assignee_user_id=conv.assigned_user_id,
            )
        )
        notify(
            session,
            conv.assigned_user_id,
            "followup.suggested",
            FOLLOWUP_TASK_TITLE,
            name,
            f"/inbox/{conv.id}",
        )
        created += 1
    return created


def _check_accounts(session: Session, now: datetime) -> int:
    from app.wa.accounts import check_stuck_connecting

    return check_stuck_connecting(session, now)


async def tick(now: datetime | None = None, *, run_followups: bool | None = None) -> dict[str, Any]:
    """One dispatcher pass (see the module docstring). ``now`` fixes the clock (tests)."""

    current = now or now_utc()
    materialised = await run_write(materialise, current)
    picked = await run_write(pick_due, current)
    results = []
    for ss_id in picked:
        try:
            results.append(await execute(ss_id, now))
        except Exception:  # noqa: BLE001 - one bad row must not stop the others
            log.exception("dispatch of %s failed", ss_id)
    completed = await run_write(complete_campaigns)
    created = 0
    due_followups = time.monotonic() - _state["last_followup"] >= FOLLOWUP_INTERVAL_SECONDS
    if run_followups or (run_followups is None and due_followups):
        _state["last_followup"] = time.monotonic()
        created = await run_write(followups, current)
    alerts = 0
    try:
        alerts = await run_write(_check_accounts, current)
    except Exception:  # noqa: BLE001 - a notification problem must not stop the dispatcher
        log.exception("checking connecting accounts failed")
    return {
        "materialised": materialised,
        "picked": len(picked),
        "results": results,
        "completed": completed,
        "followups": created,
        "connecting_alerts": alerts,
    }


def _lock_next(session: Session, campaign_id: str, now: datetime, ctx: Ctx | None = None) -> str:
    c = session.get(Campaign, campaign_id)
    if c is None:
        raise not_found("الحملة", {"id": campaign_id})
    if c.status != "running":
        raise conflict("invalid_state", "الحملة ليست قيد التشغيل", {"status": c.status})
    policy = load_policy(session, c)
    if policy.kill_switch:
        raise conflict("kill_switch", "مفتاح الإيقاف الطارئ مفعّل")
    ss = session.scalars(
        select(ScheduledSend)
        .join(CampaignRecipient, CampaignRecipient.id == ScheduledSend.recipient_id)
        .where(CampaignRecipient.campaign_id == c.id, ScheduledSend.status.in_(effects.SCHEDULED))
        .order_by(ScheduledSend.send_at, ScheduledSend.id)
        .limit(1)
    ).first()
    if ss is None:
        raise conflict("nothing_scheduled", "لا توجد رسائل مجدولة")
    account = session.get(WaAccount, ss.wa_account_id) if ss.wa_account_id else None
    if account is None or account.status != "connected":
        raise conflict("wa_not_connected", "حساب واتساب غير متصل")
    day = local_day(policy, now)
    if sends_on_day(session, account.id, day, policy.tz) >= account_cap(policy, account, day):
        raise conflict("daily_cap_reached", "تم بلوغ الحد اليومي لهذا الحساب")
    if c.daily_cap and campaign_sends_on_day(session, c.id, day, policy.tz) >= c.daily_cap:
        raise conflict("daily_cap_reached", "تم بلوغ الحد اليومي لهذه الحملة")
    planned = ss.send_at
    ss.status = "locked"
    ss.locked_at = now
    ss.send_at = now
    if ctx is not None:
        # the planner's gap and hours are bypassed on an operator's click: record who did it
        audit.record_ctx(
            session,
            ctx,
            "campaign.send_next_now",
            "campaign",
            c.id,
            None,
            {"scheduled_send_id": ss.id, "recipient_id": ss.recipient_id, "planned_send_at": planned},
        )
    return ss.id


async def send_next_now(campaign_id: str, ctx: Ctx | None = None) -> dict[str, Any]:
    """Manual pacing: send the campaign's next scheduled message now (ignores the gap and business hours)."""

    ss_id = await run_write(_lock_next, campaign_id, now_utc(), ctx)
    result = await execute(ss_id)
    if result.get("skip"):
        raise AppError("skipped", "تم تخطي المستلم بعد الفحص", 409, result)
    await run_write(complete_campaigns)
    return result


# --------------------------------------------------------------------------------------------------------
# Background task
# --------------------------------------------------------------------------------------------------------
async def _loop() -> None:
    await asyncio.sleep(INITIAL_DELAY_SECONDS)
    while True:
        try:
            await tick()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - the loop must survive anything
            log.exception("dispatcher tick failed")
        await asyncio.sleep(TICK_SECONDS)


async def start(app: Any = None) -> None:
    task = _state.get("task")
    if task is not None and not task.done():
        return
    try:
        # nothing of ours is sending yet: every locked row was left by a stopped process
        closed = await run_write(reconcile_locked, now_utc(), stale_only=False)
        if closed:
            log.warning("startup: %d locked scheduled send(s) closed as unknown delivery", closed)
    except Exception:  # noqa: BLE001 - never block the API start
        log.exception("startup reconciliation of locked sends failed")
    _state["last_followup"] = time.monotonic()  # first follow-up pass 10 min after start
    _state["task"] = asyncio.create_task(_loop(), name="salesai-dispatcher")
    log.info("dispatcher started (tick %.1f s)", TICK_SECONDS)


async def stop() -> None:
    task = _state.get("task")
    _state["task"] = None
    if task is not None and not task.done():
        task.cancel()
        with contextlib.suppress(BaseException):
            await task
