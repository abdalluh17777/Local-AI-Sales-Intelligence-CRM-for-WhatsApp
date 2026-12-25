"""Outbound messages: storing a sent message (shared with the dispatcher) and manual operator messages.

Manual replies go out without the campaign policy (business hours, caps and the kill switch are not enforced;
a warning is returned instead), with a humanised typing delay (``typing_min_s``..``typing_max_s``) and at
least ``MANUAL_MIN_GAP_SECONDS`` (20 s, SPEC 11) after the previous message of any kind on the same account.
Manual messages count toward the account's min gap for campaign/sequence sends, not toward the daily
new-conversation cap. The gateway call never runs under the database write lock; sends on one account are
serialised with ``client.send_lock(account_id)``.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.campaigns.policy import last_send_at, load_policy, typing_ms
from app.core.config import get_settings
from app.core.deps import Ctx
from app.core.errors import AppError, conflict, not_found
from app.core.time import ensure_utc, is_within_business_hours, now_utc
from app.core.ws import hub
from app.db import fts
from app.models.contacts import ContactChannel
from app.models.timeline import Attachment
from app.models.whatsapp import Conversation, Message, WaAccount
from app.wa.db import run_read, run_write
from app.wa.gateway import GatewaySendTimeout, get_client
from app.wa.service import (
    INBOUND_VALUES,
    OUTBOUND,
    add_message_activity,
    conversation_blocked,
    get_or_create_conversation,
    message_dict,
)
from app.wa.state import in_flight
from app.wa.status import apply_pending

OUTSIDE_HOURS_WARNING = "خارج ساعات العمل"
KILL_SWITCH_WARNING = "مفتاح الإيقاف الطارئ مفعّل؛ الرسائل اليدوية تُرسل، والحملات متوقفة"
MANUAL_MIN_GAP_SECONDS = 20.0
_sleep = asyncio.sleep  # tests replace it to observe the humanised gap without waiting


def record_outbound(
    session: Session,
    *,
    account_id: str | None,
    jid: str,
    text: str | None,
    wa_message_id: str | None,
    status: str,
    sent_at: datetime,
    conversation: Conversation | None = None,
    channel: ContactChannel | None = None,
    campaign_id: str | None = None,
    template_id: str | None = None,
    variant_id: str | None = None,
    sequence_step_id: str | None = None,
    rendered_from: dict[str, Any] | None = None,
    raw: dict[str, Any] | None = None,
    sent_by_user_id: str | None = None,
    media_path: str | None = None,
    media_mime: str | None = None,
    error: str | None = None,
    activity_kind: str = "wa_message",
    activity_summary: str | None = None,
    message: Message | None = None,
) -> tuple[Message, Conversation]:
    """Insert an outbound ``messages`` row (+ FTS, timeline activity, WS ``inbox.message``). ``message``: an
    existing placeholder row (see ``record_placeholder``) is completed instead of inserting a new one."""

    conv = conversation
    if conv is None and message is not None:
        conv = session.get(Conversation, message.conversation_id)
    if conv is None:
        conv, _ = get_or_create_conversation(session, account_id, jid, channel=channel)
    fields = {
        "conversation_id": conv.id,
        "direction": OUTBOUND,
        "wa_message_id": wa_message_id,
        "body": text,
        "media_path": media_path,
        "media_mime": media_mime,
        "status": status,
        "status_at": sent_at,
        "error": error,
        "template_id": template_id,
        "template_variant_id": variant_id,
        "campaign_id": campaign_id,
        "sequence_step_id": sequence_step_id,
        "rendered_from_json": rendered_from,
        "raw_json": raw or {},
        "sent_by_user_id": sent_by_user_id,
        "occurred_at": sent_at,
    }
    if message is None:
        msg = Message(**fields)
        session.add(msg)
    else:
        msg = message
        for key, value in fields.items():
            setattr(msg, key, value)
    session.flush()
    fts.index_message(session, msg)
    if status != "failed":
        conv.last_outbound_at = max(conv.last_outbound_at or sent_at, sent_at)
    add_message_activity(
        session, conv, msg, kind=activity_kind, summary=activity_summary, actor_user_id=sent_by_user_id
    )
    hub.publish_after_commit(
        session,
        "inbox.message",
        {
            "conversation_id": conv.id,
            "message_id": msg.id,
            "direction": OUTBOUND,
            "status": msg.status,
            "company_id": conv.company_id,
            "contact_id": conv.contact_id,
            "campaign_id": campaign_id,
        },
    )
    return msg, conv


def record_placeholder(
    session: Session,
    *,
    account_id: str | None,
    jid: str,
    channel: ContactChannel | None,
    text: str | None,
    at: datetime,
    campaign_id: str | None = None,
    template_id: str | None = None,
    variant_id: str | None = None,
    sequence_step_id: str | None = None,
    rendered_from: dict[str, Any] | None = None,
    raw: dict[str, Any] | None = None,
) -> Message:
    """A ``queued`` outbound row written in the same transaction that locks a scheduled send, before the
    gateway call: a send always leaves a trace. ``record_outbound(message=...)`` completes it; a crash leaves
    it for the startup reconciliation (``unknown_delivery``, never resent). No FTS/activity/WS until then."""

    conv, created = get_or_create_conversation(session, account_id, jid, channel=channel)
    msg = Message(
        conversation_id=conv.id,
        direction=OUTBOUND,
        wa_message_id=None,
        body=text,
        status="queued",
        status_at=at,
        template_id=template_id,
        template_variant_id=variant_id,
        campaign_id=campaign_id,
        sequence_step_id=sequence_step_id,
        rendered_from_json=rendered_from,
        raw_json={**(raw or {}), "placeholder": True, "conversation_created": created},
        occurred_at=at,
    )
    session.add(msg)
    session.flush()
    return msg


def drop_placeholder(session: Session, message_id: str | None) -> bool:
    """Nothing went out: delete the placeholder (and the conversation it created, when still empty)."""

    msg = session.get(Message, message_id) if message_id else None
    raw = (msg.raw_json or {}) if msg is not None else {}
    if msg is None or not raw.get("placeholder") or msg.wa_message_id is not None:
        return False
    conv = session.get(Conversation, msg.conversation_id)
    session.delete(msg)
    session.flush()
    if (
        conv is not None
        and raw.get("conversation_created")
        and not session.scalar(select(func.count(Message.id)).where(Message.conversation_id == conv.id))
    ):
        session.delete(conv)
    return True


# --------------------------------------------------------------------------------------------------------
# Manual messages
# --------------------------------------------------------------------------------------------------------
def _attachment_media(session: Session, attachment_id: str, caption: str | None) -> dict[str, Any]:
    att = session.get(Attachment, attachment_id)
    if att is None:
        raise not_found("المرفق", {"id": attachment_id})
    path = Path(att.stored_path)
    if not path.is_absolute():
        path = Path(get_settings().attachments_dir) / path
    media: dict[str, Any] = {
        "path": str(path),
        "mime": att.mime or "application/octet-stream",
        "file_name": att.file_name,
    }
    if caption:
        media["caption"] = caption
    return media


def _prepare_manual(session: Session, conversation_id: str, data: dict[str, Any], ctx: Ctx) -> dict[str, Any]:
    conv = session.get(Conversation, conversation_id)
    if conv is None:
        raise not_found("المحادثة", {"id": conversation_id})
    if conversation_blocked(session, conv):
        raise conflict("opted_out", "هذا الرقم ألغى الاشتراك أو في قائمة المنع؛ لا يمكن مراسلته")
    account_id = conv.wa_account_id
    if account_id is None:
        default = session.scalars(select(WaAccount).where(WaAccount.is_default.is_(True)).limit(1)).first()
        account_id = default.id if default else None
    if account_id is None:
        raise conflict("no_accounts", "أضف حساب واتساب أولاً")
    text = (data.get("text") or "").strip() or None
    media = _attachment_media(session, data["attachment_id"], text) if data.get("attachment_id") else None
    if not text and not media:
        raise AppError("validation", "اكتب نص الرسالة أو أرفق ملفاً", 422)
    quoted = None
    if data.get("quoted_wa_message_id"):
        q = session.scalars(
            select(Message)
            .where(Message.conversation_id == conv.id, Message.wa_message_id == data["quoted_wa_message_id"])
            .limit(1)
        ).first()
        quoted = {"wa_message_id": data["quoted_wa_message_id"]}
        if q is not None:
            quoted.update({"from_me": q.direction not in INBOUND_VALUES, "text": q.body or ""})
    policy = load_policy(session)
    warnings = [] if is_within_business_hours(now_utc(), policy.business_hours) else [OUTSIDE_HOURS_WARNING]
    if policy.kill_switch:
        warnings.append(KILL_SWITCH_WARNING)  # manual replies are not blocked by the campaign kill switch
    return {
        "conversation_id": conv.id,
        "account_id": account_id,
        "jid": conv.wa_jid,
        "text": text,
        "media": media,
        "quoted": quoted,
        "typing_ms": typing_ms(policy),
        "followup_days": policy.followup_after_send_days,
        "warnings": warnings,
        "user_id": ctx.user_id,
    }


def _record_manual(session: Session, prep: dict[str, Any], result: dict[str, Any] | None) -> dict[str, Any]:
    conv = session.get(Conversation, prep["conversation_id"])
    assert conv is not None
    now = now_utc()
    unknown = result is None
    media = prep.get("media") or {}
    msg, _ = record_outbound(
        session,
        account_id=prep["account_id"],
        jid=prep["jid"],
        conversation=conv,
        text=prep["text"],
        wa_message_id=None if unknown else result.get("wa_message_id"),
        status="queued" if unknown else "sent",
        sent_at=now,
        raw={
            "typing_ms": prep["typing_ms"],
            "quoted_wa_message_id": (prep.get("quoted") or {}).get("wa_message_id"),
            "unknown_delivery": unknown,
            "manual": True,
            "gateway_timestamp": None if unknown else result.get("timestamp"),
        },
        sent_by_user_id=prep["user_id"],
        media_path=media.get("path"),
        media_mime=media.get("mime"),
        error="send_timeout" if unknown else None,
    )
    if conv.wa_account_id is None:
        conv.wa_account_id = prep["account_id"]
    if conv.state != "opted_out":
        has_inbound = session.scalar(
            select(func.count(Message.id)).where(
                Message.conversation_id == conv.id, Message.direction.in_(INBOUND_VALUES)
            )
        )
        conv.state = "engaged" if has_inbound else "awaiting_reply"
        conv.awaiting_until = now + timedelta(days=prep["followup_days"])
    if msg.wa_message_id:
        apply_pending(session, msg)
    session.flush()
    return message_dict(msg)


def _last_any_send(session: Session, account_id: str) -> datetime | None:
    return last_send_at(session, account_id)


async def humanised_gap(account_id: str, min_gap: float = MANUAL_MIN_GAP_SECONDS) -> float:
    """Wait until ``min_gap`` seconds have passed since the account's previous outbound message of any kind
    (manual, campaign, sequence, typed on the phone). Call it while holding the account's send lock."""

    last = await run_read(_last_any_send, account_id)
    if last is None:
        return 0.0
    wait = min_gap - (now_utc() - ensure_utc(last)).total_seconds()
    if wait <= 0:
        return 0.0
    await _sleep(min(wait, min_gap))
    return wait


async def send_manual(conversation_id: str, data: dict[str, Any], ctx: Ctx) -> dict[str, Any]:
    prep = await run_write(_prepare_manual, conversation_id, data, ctx)
    client = get_client()
    warnings = list(prep["warnings"])
    in_flight.add(prep["jid"])
    try:
        try:
            async with client.send_lock(prep["account_id"]):
                await humanised_gap(prep["account_id"])
                result = await client.send(
                    prep["account_id"],
                    prep["jid"],
                    text=prep["text"] if not prep["media"] else None,
                    media=prep["media"],
                    quoted=prep["quoted"],
                    typing_ms=prep["typing_ms"],
                )
        except GatewaySendTimeout:
            message = await run_write(_record_manual, prep, None)
            warnings.append("لم يتأكد الإرسال بعد؛ ستتحدث الحالة عند وصول إشعار واتساب")
            return {"message": message, "warnings": warnings}
        message = await run_write(_record_manual, prep, result or {})
        return {"message": message, "warnings": warnings}
    finally:
        in_flight.discard(prep["jid"])
