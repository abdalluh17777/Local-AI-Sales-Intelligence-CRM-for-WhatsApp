"""Gateway webhook event handlers (``POST /internal/wa/events``), each run inside one write transaction.

Every handler is idempotent: messages are keyed on ``messages.wa_message_id`` and receipts never move a status
backwards, so the gateway's at-least-once delivery is safe.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.campaigns import effects
from app.campaigns.policy import load_policy
from app.core.time import now_utc
from app.core.ws import hub
from app.db import fts
from app.integrations.events import emit, message_payload
from app.models.contacts import Contact, ContactChannel
from app.models.whatsapp import Conversation, Message, WaAccount
from app.services.notifications import notify
from app.wa import hooks
from app.wa.accounts import apply_status
from app.wa.db import async_write_session
from app.wa.service import (
    INBOUND,
    INBOUND_VALUES,
    OUTBOUND,
    SUSPECTED_OPT_OUT,
    add_activity,
    add_message_activity,
    apply_opt_out,
    display_name,
    event_time,
    find_channel,
    get_or_create_conversation,
    is_phone_jid,
    match_opt_out,
    normalize_jid,
    opt_out_keywords,
    opt_out_phrases,
    opt_out_reason,
    snippet,
    sync_lid_blocklist,
    ts_to_dt,
)
from app.wa.state import in_flight, pending_statuses
from app.wa.status import VALID_STATUSES, adopt_unknown_delivery
from app.wa.status import apply_status as apply_message_status

log = logging.getLogger("app.wa.events")

Handler = Callable[[Session, str | None, dict[str, Any]], Awaitable[dict[str, Any]]]

RAW_KEYS_DROP = ("account_id",)


def _account(session: Session, account_id: str | None) -> WaAccount | None:
    return session.get(WaAccount, account_id) if account_id else None


# --------------------------------------------------------------------------------------------------------
# connection.update
# --------------------------------------------------------------------------------------------------------
async def on_connection_update(session: Session, account_id: str | None, p: dict[str, Any]) -> dict[str, Any]:
    account = _account(session, account_id)
    if account is None:
        return {"ignored": "unknown_account"}
    extra = {
        k: p[k]
        for k in ("qr", "qr_expires_at", "pairing_code", "retry_in_s", "status_code", "name")
        if p.get(k)
    }
    changed = apply_status(
        session, account, str(p.get("state") or ""), phone=p.get("phone"), reason=p.get("reason"), extra=extra
    )
    return {"account_id": account.id, "status": account.status, "changed": changed}


# --------------------------------------------------------------------------------------------------------
# message.received / message.sent_elsewhere
# --------------------------------------------------------------------------------------------------------
def _operator_replied(session: Session, conv: Conversation) -> bool:
    return bool(
        session.scalar(
            select(Message.id)
            .where(
                Message.conversation_id == conv.id,
                Message.direction.not_in(INBOUND_VALUES),
                Message.sent_by_user_id.is_not(None),
            )
            .limit(1)
        )
    )


async def _on_message(
    session: Session, account_id: str | None, p: dict[str, Any], *, inbound: bool
) -> dict[str, Any]:
    wa_id = p.get("wa_message_id")
    if wa_id and session.scalar(select(Message.id).where(Message.wa_message_id == wa_id).limit(1)):
        return {"duplicate": True}
    jid = normalize_jid(p.get("jid"))
    lid = normalize_jid(p.get("lid"))
    if not jid:
        return {"ignored": "no_jid"}
    account = _account(session, account_id)
    if lid and is_phone_jid(jid):
        sync_lid_blocklist(session, jid, lid)  # an opt-out from either id protects both
    channel = find_channel(session, jid, lid)
    conv, created = get_or_create_conversation(
        session, account.id if account else None, jid, lid=lid, channel=channel, push_name=p.get("push_name")
    )
    contact = session.get(Contact, conv.contact_id) if conv.contact_id else None
    if channel is None and conv.contact_channel_id:
        channel = session.get(ContactChannel, conv.contact_channel_id)
    occurred = event_time(p.get("timestamp"))
    media = p.get("media") if isinstance(p.get("media"), dict) else {}
    raw = {k: v for k, v in p.items() if k not in RAW_KEYS_DROP}
    previous_inbound = conv.last_inbound_at
    match = (
        match_opt_out(p.get("text"), opt_out_keywords(session), opt_out_phrases(session)) if inbound else None
    )
    if match is not None:
        raw["opt_out"] = match.as_dict()
    msg = Message(
        conversation_id=conv.id,
        direction=INBOUND if inbound else OUTBOUND,
        wa_message_id=wa_id,
        body=p.get("text"),
        media_path=media.get("path"),
        media_mime=media.get("mime"),
        status="read" if inbound else "sent",
        status_at=occurred,
        error=p.get("media_error"),
        raw_json=raw,
        occurred_at=occurred,
    )
    session.add(msg)
    session.flush()
    fts.index_message(session, msg)
    add_message_activity(session, conv, msg)
    opted_out = False
    suspected = False
    if inbound:
        conv.last_inbound_at = max(conv.last_inbound_at or occurred, occurred)
        conv.unread_count = (conv.unread_count or 0) + 1
        conv.awaiting_until = None
        was_opted_out = conv.state == "opted_out"
        if not was_opted_out:
            conv.state = (
                "engaged" if conv.state == "engaged" or _operator_replied(session, conv) else "replied"
            )
        certain = match is not None and match.certain
        suspected = match is not None and not certain and not was_opted_out
        effects.on_inbound(
            session,
            conv,
            channel,
            contact,
            msg,
            previous_inbound,
            stop_reason="opt_out" if certain else "reply",
            hold=suspected,
        )
        text = p.get("text")
        if certain and not was_opted_out:
            opted_out = True
            apply_opt_out(session, conv, channel, contact, reason=opt_out_reason(match, text))
            effects.on_opt_out(session, conv, channel, contact)
            conv.ai_intent_latest = "opt_out"
            emit(
                session,
                "inbox.opt_out",
                message_payload(session, conv, msg, keyword=match.keyword, confirmed_by="keyword"),
            )
            notify(
                session,
                None,
                "inbox.opt_out",
                "طلب إلغاء الاشتراك",
                f"{display_name(session, conv)} («{match.keyword}»): {snippet(text, 1000)}",
                f"/inbox/{conv.id}",
            )
        elif certain:
            opted_out = True
        elif suspected:
            # needs_attention: nothing is blocklisted; pending sends are held until the operator decides
            conv.ai_intent_latest = SUSPECTED_OPT_OUT
            notify(
                session,
                None,
                "inbox.opt_out_suspected",
                "طلب إلغاء محتمل",
                f"{display_name(session, conv)} («{match.keyword}»): {snippet(text, 1000)}",
                f"/inbox/{conv.id}",
            )
    else:
        conv.last_outbound_at = max(conv.last_outbound_at or occurred, occurred)
        if conv.state in ("replied", "engaged"):
            conv.state = "engaged"
        elif conv.state in ("new", "closed", "awaiting_reply"):
            conv.state = "awaiting_reply"
            policy = load_policy(session)
            conv.awaiting_until = occurred + timedelta(days=policy.followup_after_send_days)
        # typed on the phone to someone a campaign is about to contact: the opener must not follow
        effects.on_contacted_elsewhere(session, conv, channel, contact)
    session.flush()
    hub.publish_after_commit(
        session,
        "inbox.message",
        {
            "conversation_id": conv.id,
            "message_id": msg.id,
            "direction": msg.direction,
            "state": conv.state,
            "unread_count": conv.unread_count,
            "company_id": conv.company_id,
            "contact_id": conv.contact_id,
            "is_unknown": conv.company_id is None and conv.contact_id is None,
            "opted_out": opted_out,
            "suspected_opt_out": suspected,
            "needs_attention": conv.ai_intent_latest == SUSPECTED_OPT_OUT,
        },
    )
    if inbound and not opted_out and not suspected:
        name = display_name(session, conv)
        body = snippet(p.get("text"), 160) if p.get("text") else "[مرفق]"
        notify(session, conv.assigned_user_id, "inbox.reply", f"رد جديد من {name}", body, f"/inbox/{conv.id}")
        emit(session, "inbox.reply", message_payload(session, conv, msg, media_kind=media.get("kind")))
    if inbound:
        await hooks.run_inbound_hooks(session, conv, msg)
    return {
        "conversation_id": conv.id,
        "message_id": msg.id,
        "created": created,
        "opted_out": opted_out,
        "suspected_opt_out": suspected,
    }


async def on_message_received(session: Session, account_id: str | None, p: dict[str, Any]) -> dict[str, Any]:
    if p.get("from_me"):
        return await _on_message(session, account_id, p, inbound=False)
    return await _on_message(session, account_id, p, inbound=True)


async def on_message_sent_elsewhere(
    session: Session, account_id: str | None, p: dict[str, Any]
) -> dict[str, Any]:
    return await _on_message(session, account_id, p, inbound=False)


# --------------------------------------------------------------------------------------------------------
# message.status
# --------------------------------------------------------------------------------------------------------
async def on_message_status(session: Session, account_id: str | None, p: dict[str, Any]) -> dict[str, Any]:
    wa_id = p.get("wa_message_id")
    status = p.get("status")
    if not wa_id or status not in VALID_STATUSES:
        return {"ignored": "invalid"}
    at = ts_to_dt(p.get("timestamp"))
    msg = session.scalars(select(Message).where(Message.wa_message_id == wa_id).limit(1)).first()
    if msg is not None and msg.direction in INBOUND_VALUES:
        # the operator read an inbound message on the phone
        conv = session.get(Conversation, msg.conversation_id)
        if conv is not None and status in ("read", "played") and conv.unread_count:
            conv.unread_count = 0
            hub.publish_after_commit(
                session,
                "inbox.status",
                {"conversation_id": conv.id, "message_id": msg.id, "status": "read_by_operator"},
            )
        return {"inbound_read": True}
    if msg is None and p.get("from_me") is False:
        return {"ignored": "unknown_inbound"}
    if msg is None:
        jid = normalize_jid(p.get("jid"))
        if jid not in in_flight:  # a send to this JID in progress owns unknown ids
            msg = adopt_unknown_delivery(session, account_id, jid, wa_id)
    if msg is None:
        pending_statuses.add(wa_id, status, at, p.get("error"))
        return {"pending": True}
    applied = apply_message_status(session, msg, status, at, p.get("error"))
    return {"message_id": msg.id, "applied": applied, "status": msg.status}


# --------------------------------------------------------------------------------------------------------
# message.reaction, contact.update, call.received
# --------------------------------------------------------------------------------------------------------
async def on_message_reaction(session: Session, account_id: str | None, p: dict[str, Any]) -> dict[str, Any]:
    target = p.get("target_wa_message_id")
    msg = (
        session.scalars(select(Message).where(Message.wa_message_id == target).limit(1)).first()
        if target
        else None
    )
    if msg is None:
        return {"ignored": "unknown_target"}
    raw = dict(msg.raw_json or {})
    reactions = [r for r in raw.get("reactions", []) if r.get("from_me") != bool(p.get("from_me"))]
    if not p.get("removed") and p.get("emoji"):
        reactions.append(
            {
                "emoji": p.get("emoji"),
                "from_me": bool(p.get("from_me")),
                "at": ts_to_dt(p.get("timestamp")).isoformat(),
            }
        )
    raw["reactions"] = reactions
    msg.raw_json = raw
    hub.publish_after_commit(
        session,
        "inbox.reaction",
        {"conversation_id": msg.conversation_id, "message_id": msg.id, "reactions": reactions},
    )
    return {"message_id": msg.id}


async def on_contact_update(session: Session, account_id: str | None, p: dict[str, Any]) -> dict[str, Any]:
    jid = normalize_jid(p.get("jid"))
    if not jid:
        return {"ignored": "no_jid"}
    name = p.get("verified_name") or p.get("name") or p.get("notify")
    channel = find_channel(session, jid)
    updated = False
    if channel is not None and name and (p.get("verified_name") or not channel.wa_business_name):
        if channel.wa_business_name != name:
            channel.wa_business_name = str(name)[:200]
            updated = True
            contact = session.get(Contact, channel.contact_id)
            if contact is not None:
                fts.reindex_contact(session, contact)
    for conv in session.scalars(select(Conversation).where(Conversation.wa_jid == jid)):
        if (
            conv.company_id is None
            and conv.contact_id is None
            and p.get("notify")
            and conv.ai_summary != p["notify"]
        ):
            conv.ai_summary = str(p["notify"])[:200]
            updated = True
    return {"updated": updated}


async def on_call_received(session: Session, account_id: str | None, p: dict[str, Any]) -> dict[str, Any]:
    jid = normalize_jid(p.get("jid"))
    channel = find_channel(session, jid) if jid else None
    contact = session.get(Contact, channel.contact_id) if channel else None
    if contact is None or not contact.company_id:
        return {"logged": False}
    add_activity(
        session,
        kind="call",
        company_id=contact.company_id,
        contact_id=contact.id,
        summary="مكالمة واتساب واردة" + (" (فيديو)" if p.get("is_video") else ""),
        payload={"source": "whatsapp", "call_id": p.get("call_id"), "jid": jid, "offline": p.get("offline")},
        occurred_at=ts_to_dt(p.get("timestamp")),
    )
    return {"logged": True}


HANDLERS: dict[str, Handler] = {
    "connection.update": on_connection_update,
    "message.received": on_message_received,
    "message.sent_elsewhere": on_message_sent_elsewhere,
    "message.status": on_message_status,
    "message.reaction": on_message_reaction,
    "contact.update": on_contact_update,
    "call.received": on_call_received,
}


async def process_event(event: dict[str, Any]) -> dict[str, Any]:
    """Dispatch one gateway event (``{event_id, type, account_id, at, payload}``) in a write transaction."""

    etype = str(event.get("type") or "")
    payload = event.get("payload") if isinstance(event.get("payload"), dict) else {}
    account_id = event.get("account_id") or payload.get("account_id")
    handler = HANDLERS.get(etype)
    if handler is None:
        log.info("ignoring gateway event type %r", etype)
        return {"ignored": etype or "no_type"}
    async with async_write_session() as session:
        if not account_id or session.get(WaAccount, account_id) is None:
            # an account the CRM does not know (deleted, or another installation's gateway): never create
            # conversations without an account (they would escape the caps and gaps)
            log.warning(
                "ignoring %s event %s for unknown account %r", etype, event.get("event_id"), account_id
            )
            return {"ignored": "unknown_account"}
        result = await handler(session, account_id, payload)
    log.debug("event %s %s -> %s (%s)", event.get("event_id"), etype, result, now_utc().isoformat())
    return result
