"""Sequences (ordered follow-up steps) and enrollments (SPEC sections 4 and 10, Sequences).

A step is ``{delay_days, relative_to: send | read, template_id}``, stored as ``sequence_steps.delay_rule``
``days_after_send`` / ``days_after_read``. ``enrollments.current_step`` is the 0-based index of the next step;
``next_run_at`` is when the dispatcher materialises it into ``scheduled_sends`` (None while waiting for a read
receipt or while a send is in flight). Replies and opt-outs stop enrollments (``stopped_reply``).
"""

from __future__ import annotations

import random
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.campaigns.audience import pick_channel
from app.campaigns.effects import OPEN_SENDS, cancel_enrollment_sends
from app.core.deps import Ctx
from app.core.errors import AppError, conflict, not_found
from app.core.time import next_business_moment, now_utc
from app.models.campaigns import (
    Campaign,
    CampaignRecipient,
    Enrollment,
    ScheduledSend,
    Sequence,
    SequenceStep,
    Template,
    TemplateVariant,
)
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.whatsapp import Conversation, Message, WaAccount
from app.services import audit
from app.wa.service import OUTBOUND_VALUES, channel_jid, is_blocked

RELATIVE_TO_RULE = {"send": "days_after_send", "read": "days_after_read"}
RULE_TO_RELATIVE = {v: k for k, v in RELATIVE_TO_RULE.items()}
ENROLL_DEFAULT_STATUSES = ("sent", "delivered", "read")


# --------------------------------------------------------------------------------------------------------
# Steps and timing
# --------------------------------------------------------------------------------------------------------
def steps_of(session: Session, sequence_id: str) -> list[SequenceStep]:
    return list(
        session.scalars(
            select(SequenceStep)
            .where(SequenceStep.sequence_id == sequence_id)
            .order_by(SequenceStep.step_order, SequenceStep.created_at)
        )
    )


def step_at(session: Session, sequence_id: str, index: int) -> SequenceStep | None:
    steps = steps_of(session, sequence_id)
    return steps[index] if 0 <= index < len(steps) else None


def last_outbound(session: Session, contact_id: str | None, channel_id: str | None) -> Message | None:
    conds = []
    if contact_id:
        conds.append(Conversation.contact_id == contact_id)
    if channel_id:
        conds.append(Conversation.contact_channel_id == channel_id)
    if not conds:
        return None
    return session.scalars(
        select(Message)
        .join(Conversation, Conversation.id == Message.conversation_id)
        .where(or_(*conds), Message.direction.in_(OUTBOUND_VALUES), Message.status != "failed")
        .order_by(Message.occurred_at.desc())
        .limit(1)
    ).first()


def compute_next_run(
    session: Session, enrollment: Enrollment, step: SequenceStep, now: datetime
) -> datetime | None:
    """``days_after_send``: last outbound message (or now) + delay. ``days_after_read``: its read time +
    delay,
    None while it is unread (the read receipt sets it)."""

    last = last_outbound(session, enrollment.contact_id, enrollment.contact_channel_id)
    delay = timedelta(days=step.delay_days)
    if step.delay_rule == "days_after_read":
        if last is None:
            return now + delay
        if last.status in ("read", "played"):
            return (last.status_at or last.occurred_at) + delay
        return None
    return (last.occurred_at if last else now) + delay


def on_step_sent(session: Session, enrollment: Enrollment, sent_at: datetime) -> None:
    enrollment.current_step += 1
    nxt = step_at(session, enrollment.sequence_id, enrollment.current_step)
    if nxt is None:
        enrollment.state = "completed"
        enrollment.next_run_at = None
        enrollment.stop_reason = None
        return
    enrollment.next_run_at = compute_next_run(session, enrollment, nxt, sent_at)


def on_campaign_send(
    session: Session, contact_id: str | None, channel_id: str | None, sent_at: datetime
) -> None:
    """A first-contact message went out: enrollments that have not sent a step yet count from it."""

    conds = []
    if contact_id:
        conds.append(Enrollment.contact_id == contact_id)
    if channel_id:
        conds.append(Enrollment.contact_channel_id == channel_id)
    if not conds:
        return
    for e in session.scalars(
        select(Enrollment).where(or_(*conds), Enrollment.state == "active", Enrollment.current_step == 0)
    ):
        step = step_at(session, e.sequence_id, 0)
        if step is not None:
            e.next_run_at = compute_next_run(session, e, step, sent_at)


def pick_variant(session: Session, template_id: str, seed: Any) -> TemplateVariant | None:
    variants = [
        v
        for v in session.scalars(
            select(TemplateVariant)
            .where(TemplateVariant.template_id == template_id)
            .order_by(TemplateVariant.label)
        )
        if (v.weight or 0) > 0
    ]
    if not variants:
        return None
    rng = random.Random(f"{seed}:variant")
    return rng.choices(variants, weights=[v.weight for v in variants], k=1)[0]


# --------------------------------------------------------------------------------------------------------
# Output
# --------------------------------------------------------------------------------------------------------
def step_dict(session: Session, step: SequenceStep) -> dict[str, Any]:
    template = session.get(Template, step.template_id) if step.template_id else None
    return {
        "id": step.id,
        "step_order": step.step_order,
        "delay_days": step.delay_days,
        "relative_to": RULE_TO_RELATIVE.get(step.delay_rule, "send"),
        "delay_rule": step.delay_rule,
        "template_id": step.template_id,
        "template_name": template.name if template else None,
        "stop_on_reply": True,
    }


def sequence_dict(session: Session, seq: Sequence) -> dict[str, Any]:
    counts = dict(
        session.execute(
            select(Enrollment.state, func.count(Enrollment.id))
            .where(Enrollment.sequence_id == seq.id)
            .group_by(Enrollment.state)
        ).all()
    )
    return {
        "id": seq.id,
        "name": seq.name,
        "description": seq.description,
        "is_active": seq.is_active,
        "steps": [step_dict(session, s) for s in steps_of(session, seq.id)],
        "enrollment_counts": {k: int(v) for k, v in counts.items()},
        "created_at": seq.created_at,
        "updated_at": seq.updated_at,
    }


def enrollment_dict(session: Session, e: Enrollment, steps_total: int | None = None) -> dict[str, Any]:
    company = session.get(Company, e.company_id) if e.company_id else None
    contact = session.get(Contact, e.contact_id) if e.contact_id else None
    seq = session.get(Sequence, e.sequence_id)
    if steps_total is None:
        steps_total = len(steps_of(session, e.sequence_id))
    return {
        "id": e.id,
        "sequence_id": e.sequence_id,
        "sequence_name": seq.name if seq else None,
        "company_id": e.company_id,
        "company_name": company.name if company else None,
        "contact_id": e.contact_id,
        "contact_name": contact.full_name if contact else None,
        "contact_channel_id": e.contact_channel_id,
        "current_step": e.current_step,
        "steps_total": steps_total,
        "state": e.state,
        "stop_reason": e.stop_reason,
        "next_run_at": e.next_run_at,
        "created_at": e.created_at,
        "updated_at": e.updated_at,
    }


# --------------------------------------------------------------------------------------------------------
# CRUD
# --------------------------------------------------------------------------------------------------------
def _get(session: Session, sequence_id: str) -> Sequence:
    seq = session.get(Sequence, sequence_id)
    if seq is None:
        raise not_found("التسلسل", {"id": sequence_id})
    return seq


def _replace_steps(session: Session, ctx: Ctx, seq: Sequence, steps: list[dict[str, Any]]) -> list[str]:
    warnings: list[str] = []
    for i, s in enumerate(steps):
        template = session.get(Template, s["template_id"])
        if template is None:
            raise AppError(
                "invalid_template", "القالب غير موجود", 422, {"step": i, "template_id": s["template_id"]}
            )
        if s.get("variant_id"):
            warnings.append("variant_id_not_stored")
    # update rows in place by position, so open sends and message history keep their step
    existing = steps_of(session, seq.id)
    for i, s in enumerate(steps):
        rule = RELATIVE_TO_RULE[s.get("relative_to") or "send"]
        if i < len(existing):
            row = existing[i]
            row.step_order, row.delay_rule, row.delay_days = i, rule, int(s["delay_days"])
            row.template_id, row.updated_by = s["template_id"], ctx.user_id
        else:
            session.add(
                SequenceStep(
                    sequence_id=seq.id,
                    step_order=i,
                    delay_rule=rule,
                    delay_days=int(s["delay_days"]),
                    template_id=s["template_id"],
                    stop_on_reply=True,
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
            )
    for extra in existing[len(steps) :]:
        session.delete(extra)
    session.flush()
    return warnings


def create_sequence(session: Session, ctx: Ctx, data: dict[str, Any]) -> Sequence:
    seq = Sequence(
        name=data["name"],
        description=data.get("description"),
        is_active=data.get("is_active", True),
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(seq)
    session.flush()
    _replace_steps(session, ctx, seq, data.get("steps") or [])
    audit.record_ctx(session, ctx, "sequence.create", "sequence", seq.id, None, {"name": seq.name})
    return seq


def update_sequence(session: Session, ctx: Ctx, sequence_id: str, data: dict[str, Any]) -> Sequence:
    seq = _get(session, sequence_id)
    before = {"name": seq.name, "description": seq.description, "is_active": seq.is_active}
    for key in ("name", "description", "is_active"):
        if key in data and data[key] is not None:
            setattr(seq, key, data[key])
    if data.get("steps") is not None:
        busy = session.scalar(
            select(func.count(Enrollment.id)).where(
                Enrollment.sequence_id == seq.id, Enrollment.state.in_(("active", "paused"))
            )
        )
        current = len(steps_of(session, seq.id))
        if busy and len(data["steps"]) < current:
            raise conflict("sequence_in_use", "لا يمكن حذف خطوات من تسلسل له تسجيلات نشطة", {"active": busy})
        _replace_steps(session, ctx, seq, data["steps"])
    seq.updated_by = ctx.user_id
    audit.record_change(
        session,
        ctx,
        "sequence.update",
        "sequence",
        seq.id,
        before,
        {"name": seq.name, "description": seq.description, "is_active": seq.is_active},
    )
    return seq


def delete_sequence(session: Session, ctx: Ctx, sequence_id: str) -> None:
    seq = _get(session, sequence_id)
    busy = session.scalar(
        select(func.count(Enrollment.id)).where(
            Enrollment.sequence_id == seq.id, Enrollment.state.in_(("active", "paused"))
        )
    )
    if busy:
        raise conflict("sequence_in_use", "أوقف التسجيلات النشطة قبل حذف التسلسل", {"active": busy})
    audit.record_ctx(session, ctx, "sequence.delete", "sequence", seq.id, {"name": seq.name}, None)
    session.delete(seq)


def list_sequences(session: Session) -> list[Sequence]:
    return list(session.scalars(select(Sequence).order_by(Sequence.created_at.desc())))


def get_sequence(session: Session, sequence_id: str) -> Sequence:
    return _get(session, sequence_id)


# --------------------------------------------------------------------------------------------------------
# Enrollment
# --------------------------------------------------------------------------------------------------------
def _already_enrolled(
    session: Session, sequence_id: str, company_id: str | None, contact_id: str | None
) -> bool:
    conds = []
    if company_id:
        conds.append(Enrollment.company_id == company_id)
    if contact_id:
        conds.append(Enrollment.contact_id == contact_id)
    if not conds:
        return False
    return bool(
        session.scalar(
            select(func.count(Enrollment.id)).where(
                Enrollment.sequence_id == sequence_id,
                Enrollment.state.in_(("active", "paused")),
                or_(*conds),
            )
        )
    )


def enroll(session: Session, ctx: Ctx, sequence_id: str, data: dict[str, Any]) -> dict[str, Any]:
    seq = _get(session, sequence_id)
    steps = steps_of(session, seq.id)
    if not steps:
        raise conflict("sequence_empty", "أضف خطوة واحدة على الأقل قبل التسجيل")
    targets: list[tuple[str | None, Contact | None, ContactChannel | None, str | None]] = []
    if data.get("campaign_id"):
        campaign = session.get(Campaign, data["campaign_id"])
        if campaign is None:
            raise not_found("الحملة", {"id": data["campaign_id"]})
        statuses = data.get("recipient_status") or list(ENROLL_DEFAULT_STATUSES)
        for r in session.scalars(
            select(CampaignRecipient).where(
                CampaignRecipient.campaign_id == campaign.id, CampaignRecipient.status.in_(statuses)
            )
        ):
            contact = session.get(Contact, r.contact_id) if r.contact_id else None
            channel = session.get(ContactChannel, r.contact_channel_id) if r.contact_channel_id else None
            targets.append((r.company_id, contact, channel, None if channel else "no_mobile"))
    for company_id in data.get("company_ids") or []:
        if session.get(Company, company_id) is None:
            targets.append((company_id, None, None, "not_found"))
            continue
        contact, channel, why = pick_channel(session, company_id)
        targets.append((company_id, contact, channel, why))
    now = now_utc()
    enrolled: list[str] = []
    skipped: list[dict[str, Any]] = []
    seen: set[str] = set()
    for company_id, contact, channel, why in targets:
        key = company_id or (contact.id if contact else "")
        if key in seen:
            continue
        seen.add(key)
        if why is None and contact is not None and contact.consent_status == "opted_out":
            why = "opted_out"
        if (
            why is None
            and channel is not None
            and is_blocked(session, channel.value_e164, channel_jid(channel))
        ):
            why = "opted_out"
        if why is None and _already_enrolled(session, seq.id, company_id, contact.id if contact else None):
            why = "already_enrolled"
        if why is not None:
            company = session.get(Company, company_id) if company_id else None
            skipped.append(
                {"company_id": company_id, "company_name": company.name if company else None, "reason": why}
            )
            continue
        e = Enrollment(
            sequence_id=seq.id,
            company_id=company_id,
            contact_id=contact.id if contact else None,
            contact_channel_id=channel.id if channel else None,
            current_step=0,
            state="active",
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        session.add(e)
        session.flush()
        e.next_run_at = compute_next_run(session, e, steps[0], now)
        enrolled.append(e.id)
    audit.record_ctx(
        session,
        ctx,
        "sequence.enroll",
        "sequence",
        seq.id,
        None,
        {"enrolled": len(enrolled), "skipped": len(skipped)},
    )
    return {"enrolled": len(enrolled), "enrollment_ids": enrolled, "skipped": skipped}


def stop_enrollment(session: Session, ctx: Ctx, enrollment_id: str) -> Enrollment:
    e = session.get(Enrollment, enrollment_id)
    if e is None:
        raise not_found("التسجيل", {"id": enrollment_id})
    if e.state in ("active", "paused"):
        e.state = "stopped_manual"
        e.stop_reason = "manual"
        e.next_run_at = None
        e.updated_by = ctx.user_id
        cancel_enrollment_sends(session, [e.id], "manual")
        audit.record_ctx(session, ctx, "enrollment.stop", "enrollment", e.id, None, {"state": e.state})
    return e


def list_enrollments(
    session: Session, sequence_id: str | None, state: list[str] | None, page: int, page_size: int
) -> tuple[list[Enrollment], int]:
    stmt = select(Enrollment)
    if sequence_id:
        stmt = stmt.where(Enrollment.sequence_id == sequence_id)
    if state:
        stmt = stmt.where(Enrollment.state.in_(state))
    total = int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = list(
        session.scalars(
            stmt.order_by(Enrollment.created_at.desc(), Enrollment.id)
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
    )
    return rows, total


# --------------------------------------------------------------------------------------------------------
# Dispatcher support
# --------------------------------------------------------------------------------------------------------
def account_for(session: Session, enrollment: Enrollment) -> WaAccount | None:
    """A connected account: the person's latest conversation's, else the default, else any; when none is
    connected, the default (the send then waits for it)."""

    if enrollment.contact_id:
        conv = session.scalars(
            select(Conversation)
            .where(Conversation.contact_id == enrollment.contact_id, Conversation.wa_account_id.is_not(None))
            .order_by(Conversation.updated_at.desc())
            .limit(1)
        ).first()
        account = session.get(WaAccount, conv.wa_account_id) if conv is not None else None
        if account is not None and account.status == "connected":
            return account
    default = session.scalars(select(WaAccount).where(WaAccount.is_default.is_(True)).limit(1)).first()
    if default is not None and default.status == "connected":
        return default
    connected = session.scalars(
        select(WaAccount).where(WaAccount.status == "connected").order_by(WaAccount.created_at).limit(1)
    ).first()
    return connected or default


def materialise_due(session: Session, now: datetime, business_hours: dict[str, Any]) -> int:
    """Create ``scheduled_sends`` for enrollments whose next step is due."""

    created = 0
    due = list(
        session.scalars(
            select(Enrollment)
            .where(
                Enrollment.state == "active",
                Enrollment.next_run_at.is_not(None),
                Enrollment.next_run_at <= now,
            )
            .order_by(Enrollment.next_run_at)
            .limit(200)
        )
    )
    for e in due:
        seq = session.get(Sequence, e.sequence_id)
        if seq is None or not seq.is_active:
            continue
        if session.scalar(
            select(func.count(ScheduledSend.id)).where(
                ScheduledSend.enrollment_id == e.id, ScheduledSend.status.in_(OPEN_SENDS)
            )
        ):
            continue
        step = step_at(session, e.sequence_id, e.current_step)
        if step is None:
            e.state = "completed"
            e.next_run_at = None
            continue
        contact = session.get(Contact, e.contact_id) if e.contact_id else None
        channel = session.get(ContactChannel, e.contact_channel_id) if e.contact_channel_id else None
        if (contact is not None and contact.consent_status == "opted_out") or (
            channel is not None and is_blocked(session, channel.value_e164, channel_jid(channel))
        ):
            e.state = "stopped_reply"
            e.stop_reason = "opt_out"
            e.next_run_at = None
            continue
        if channel is None:
            e.state = "stopped_manual"
            e.stop_reason = "no_channel"
            e.next_run_at = None
            continue
        account = account_for(session, e)
        if account is None:
            continue
        session.add(
            ScheduledSend(
                enrollment_id=e.id,
                sequence_step_id=step.id,
                wa_account_id=account.id,
                send_at=next_business_moment(now, business_hours),
                status="scheduled",
            )
        )
        e.next_run_at = None
        created += 1
    session.flush()
    return created
