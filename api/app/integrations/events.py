"""Outbound webhook events: ``emit(session, event, payload)`` queues one delivery per subscribed webhook.

Called from the places that already announce these moments (WhatsApp webhook handlers, deals won/lost,
campaign completion, contact creation). The rows are added to the caller's transaction, so a rolled-back
change never reaches a subscriber; the delivery worker (``app.integrations.webhooks``) sends them. ``emit``
never raises: a problem is logged and the caller carries on.
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.ids import new_id
from app.core.time import now_utc

log = logging.getLogger("app.integrations.events")

EVENTS: dict[str, str] = {
    "inbox.reply": "رد جديد في صندوق الوارد",
    "inbox.opt_out": "طلب إلغاء اشتراك",
    "deal.won": "صفقة مكسوبة",
    "deal.lost": "صفقة مفقودة",
    "campaign.completed": "اكتمال حملة",
    "contact.created": "جهة اتصال جديدة",
}
TEST_EVENT = "webhook.test"


def envelope(delivery_id: str, event: str, data: dict[str, Any]) -> dict[str, Any]:
    return {"id": delivery_id, "event": event, "occurred_at": now_utc().isoformat(), "data": data}


def emit(session: Session, event: str, payload: dict[str, Any]) -> int:
    """Queue ``event`` for every active webhook subscribed to it; returns the number of deliveries queued."""

    from app.models.integrations import OutboundWebhook, WebhookDelivery

    if event not in EVENTS:
        log.warning("unknown webhook event %r not emitted", event)
        return 0
    try:
        hooks = session.execute(
            select(OutboundWebhook.id, OutboundWebhook.events_json).where(OutboundWebhook.is_active.is_(True))
        ).all()
        queued = 0
        now = now_utc()
        for webhook_id, events in hooks:
            wanted = events if isinstance(events, list) else []
            if event not in wanted and "*" not in wanted:
                continue
            delivery_id = new_id()
            session.add(
                WebhookDelivery(
                    id=delivery_id,
                    webhook_id=webhook_id,
                    event=event,
                    payload_json=envelope(delivery_id, event, _jsonable(payload)),
                    status="pending",
                    attempts=0,
                    next_attempt_at=now,
                )
            )
            queued += 1
        if queued:
            from app.integrations import webhooks

            webhooks.wake_after_commit(session)
        return queued
    except Exception:  # noqa: BLE001 - a subscriber problem must never break the CRM write
        log.exception("could not queue webhook event %s", event)
        return 0


def _jsonable(value: Any) -> Any:
    from app.services.audit import jsonable

    return jsonable(value)


# --------------------------------------------------------------------------------------------------------
# Payload builders (no phone numbers beyond what the subscriber needs to act on the event)
# --------------------------------------------------------------------------------------------------------
def contact_payload(session: Session, contact: Any) -> dict[str, Any]:
    from app.models.companies import Company

    company = session.get(Company, contact.company_id) if contact.company_id else None
    channels = [
        {"kind": ch.kind, "value": ch.value_e164 or ch.value_normalized or ch.value_raw}
        for ch in (getattr(contact, "channels", None) or [])
    ]
    return {
        "contact_id": contact.id,
        "full_name": contact.full_name,
        "role": contact.role,
        "source": getattr(contact, "source", None),
        "company_id": contact.company_id,
        "company_name": company.name if company else None,
        "channels": channels,
    }


def deal_payload(session: Session, deal: Any) -> dict[str, Any]:
    from app.models.companies import Company

    company = session.get(Company, deal.company_id) if deal.company_id else None
    return {
        "deal_id": deal.id,
        "title": deal.title,
        "plan": deal.plan,
        "value_sar": deal.value_sar,
        "company_id": deal.company_id,
        "company_name": company.name if company else None,
        "won_at": deal.won_at,
        "lost_at": deal.lost_at,
        "lost_reason": deal.lost_reason,
        "owner_user_id": deal.owner_user_id,
    }


def message_payload(session: Session, conv: Any, msg: Any, **extra: Any) -> dict[str, Any]:
    from app.models.companies import Company
    from app.models.contacts import Contact

    company = session.get(Company, conv.company_id) if conv.company_id else None
    contact = session.get(Contact, conv.contact_id) if conv.contact_id else None
    phone = None
    jid = conv.wa_jid or ""
    if jid.endswith("@s.whatsapp.net"):
        phone = "+" + jid.split("@", 1)[0].split(":", 1)[0]
    return {
        "conversation_id": conv.id,
        "message_id": msg.id,
        "text": msg.body,
        "occurred_at": msg.occurred_at,
        "phone": phone,
        "company_id": conv.company_id,
        "company_name": company.name if company else None,
        "contact_id": conv.contact_id,
        "contact_name": contact.full_name if contact else None,
        **extra,
    }
