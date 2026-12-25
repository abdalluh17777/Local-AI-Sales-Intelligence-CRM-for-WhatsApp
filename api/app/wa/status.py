"""Delivery receipts: monotonic message status, mirrored to campaigns/sequences; failure counting."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.ws import hub
from app.models.campaigns import Campaign
from app.models.whatsapp import Conversation, Message
from app.wa.service import STATUS_RANK
from app.wa.state import failures, pending_statuses

log = logging.getLogger("app.wa.status")

VALID_STATUSES = (*STATUS_RANK, "failed")


def apply_status(
    session: Session, message: Message, status: str, at: datetime, error: str | None = None
) -> bool:
    """Apply a receipt; returns False when it would move the status backwards (ignored)."""

    from app.campaigns import effects
    from app.campaigns.policy import load_policy

    if status not in VALID_STATUSES:
        return False
    if status == "failed":
        if message.status not in ("queued", "sent"):
            return False
        message.status = "failed"
        message.error = (error or "failed")[:500]
    else:
        if STATUS_RANK.get(status, -1) <= STATUS_RANK.get(message.status, -1) or message.status == "failed":
            return False
        message.status = status
    message.status_at = at
    raw = dict(message.raw_json or {})
    if raw.get("unknown_delivery"):
        raw["unknown_delivery"] = False
        raw["delivery_settled_at"] = at.isoformat()
        message.raw_json = raw
    conv = session.get(Conversation, message.conversation_id)
    effects.mirror_status(session, message, status, at, error)
    campaign = session.get(Campaign, message.campaign_id) if message.campaign_id else None
    policy = load_policy(session, campaign)
    if status in ("read", "played") and conv is not None:
        if conv.state == "awaiting_reply":
            conv.awaiting_until = at + timedelta(days=policy.followup_after_read_days)
        effects.on_read(session, conv, message, at)
    account_id = conv.wa_account_id if conv is not None else None
    if status == "failed" and account_id:
        count = failures.record(account_id)
        if campaign is not None:
            effects.bump_stats(campaign, consecutive_failures=count, last_failure=error or "failed")
        if count >= policy.consecutive_failures_pause:
            effects.pause_campaigns_for_account(
                session, account_id, "consecutive_failures", f"{count} إخفاقات متتالية"
            )
    elif status in ("delivered", "read", "played") and account_id:
        failures.reset(account_id)
    hub.publish_after_commit(
        session,
        "inbox.status",
        {
            "conversation_id": message.conversation_id,
            "message_id": message.id,
            "wa_message_id": message.wa_message_id,
            "status": message.status,
            "campaign_id": message.campaign_id,
        },
    )
    return True


def apply_pending(session: Session, message: Message) -> int:
    """Apply receipts that arrived before ``message.wa_message_id`` was stored."""

    applied = 0
    for status, at, error in sorted(
        pending_statuses.pop(message.wa_message_id), key=lambda s: STATUS_RANK.get(s[0], 9)
    ):
        if apply_status(session, message, status, at, error):
            applied += 1
    return applied


def adopt_unknown_delivery(
    session: Session, account_id: str | None, jid: str | None, wa_message_id: str
) -> Message | None:
    """A receipt for an unknown id: settle the latest send that timed out (``unknown_delivery``) to that
    JID."""

    if not jid:
        return None
    stmt = (
        select(Message)
        .join(Conversation, Conversation.id == Message.conversation_id)
        .where(
            Conversation.wa_jid == jid,
            Message.wa_message_id.is_(None),
            Message.direction.in_(("outbound", "out")),
            Message.status == "queued",
        )
        .order_by(Message.occurred_at.desc())
        .limit(5)
    )
    if account_id:
        stmt = stmt.where(Conversation.wa_account_id == account_id)
    for m in session.scalars(stmt):
        if (m.raw_json or {}).get("unknown_delivery"):
            m.wa_message_id = wa_message_id
            return m
    return None
