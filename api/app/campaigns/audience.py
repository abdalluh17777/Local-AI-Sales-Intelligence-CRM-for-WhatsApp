"""Audience resolution: companies from a filter -> one WhatsApp channel per company (SPEC 6, step 1).

Channel rule (``app.services.wa_eligibility``): the decision maker's verified number -> any verified number
(mobile, or a 920 / landline number a check confirmed on WhatsApp) -> any unverified mobile (yellow) -> none
(excluded ``no_mobile``). Numbers known not to be on WhatsApp, opted-out contacts and blocklisted
numbers are never picked (excluded ``opted_out`` when that leaves nothing). Companies with a message in
``dedupe_days`` are excluded ``recent_contact``.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import AppError
from app.core.time import now_utc
from app.models.campaigns import Campaign, CampaignRecipient, ScheduledSend
from app.models.contacts import Contact, ContactChannel
from app.models.customization import SavedView
from app.models.timeline import Activity
from app.models.whatsapp import Conversation, Message
from app.services import companies as companies_service
from app.services.wa_eligibility import wa_usable
from app.wa.service import channel_jid, is_blocked

FILTER_KEYS = (
    "q",
    "audit_class",
    "city",
    "lifecycle_stage",
    "tag",
    "owner_user_id",
    "has_verified_mobile",
    "is_archived",
    "targeting_decision",
    "min_score",
)
LIST_KEYS = ("audit_class", "city", "lifecycle_stage", "tag")
MAX_AUDIENCE = 20000


def _as_list(value: Any) -> list[str] | None:
    if value is None:
        return None
    if isinstance(value, str):
        return [p.strip() for p in value.split(",") if p.strip()]
    return [str(v) for v in value if str(v).strip()]


def company_ids_for(session: Session, flt: dict[str, Any], user_id: str | None = None) -> list[str]:
    """Company ids for an audience filter: explicit ``company_ids``, a ``saved_view_id`` and/or the company
    list
    filters (``q``, ``audit_class``, ``city``, ``lifecycle_stage``, ``tag``, ``owner_user_id``,
    ``has_verified_mobile``, ``targeting_decision``, ``min_score``, ``is_archived``)."""

    flt = dict(flt or {})
    days = flt.pop("not_contacted_days", None)
    ids = _company_ids(session, flt, user_id)
    if days:
        recent = recently_contacted(session, ids, int(days))
        ids = [i for i in ids if i not in recent]
    return ids


def recently_contacted(session: Session, company_ids: list[str], days: int) -> set[str]:
    """Companies with an outbound message (not failed) or a logged call / e-mail / meeting in ``days``."""

    if not company_ids:
        return set()
    since = now_utc() - timedelta(days=days)
    found: set[str] = set()
    for chunk in (company_ids[i : i + 500] for i in range(0, len(company_ids), 500)):
        found |= set(
            session.scalars(
                select(Conversation.company_id)
                .join(Message, Message.conversation_id == Conversation.id)
                .where(
                    Conversation.company_id.in_(chunk),
                    Message.direction.in_(("outbound", "out")),
                    Message.status != "failed",
                    Message.occurred_at >= since,
                )
                .distinct()
            )
        )
        found |= set(
            session.scalars(
                select(Activity.company_id)
                .where(
                    Activity.company_id.in_(chunk),
                    Activity.kind.in_(("call", "email", "meeting")),
                    Activity.occurred_at >= since,
                )
                .distinct()
            )
        )
    return found


def _company_ids(session: Session, flt: dict[str, Any], user_id: str | None) -> list[str]:
    view_id = flt.pop("saved_view_id", None)
    if view_id:
        view = session.get(SavedView, view_id)
        if view is None or (view.owner_user_id != user_id and not view.is_shared):
            raise AppError("not_found", "العرض غير موجود", 404, {"saved_view_id": view_id})
        flt = {**(view.filters_json or {}), **flt}
    explicit = flt.pop("company_ids", None)
    kwargs: dict[str, Any] = {}
    for key in FILTER_KEYS:
        if key in flt and flt[key] not in (None, "", []):
            kwargs[key] = _as_list(flt[key]) if key in LIST_KEYS else flt[key]
    if explicit is not None:
        # hand-picked companies: exactly those that exist (archived ones too, as in the exports), narrowed by
        # any filters given with them, in the order they were picked
        ids = list(dict.fromkeys(str(i) for i in explicit))
        kwargs.setdefault("is_archived", None)
        allowed = set(
            companies_service.filtered_company_ids(
                session, sort="-fit_score", limit=MAX_AUDIENCE, ids=ids, **kwargs
            )
        )
        return [i for i in ids if i in allowed]
    kwargs.setdefault("is_archived", False)
    return companies_service.filtered_company_ids(session, sort="-fit_score", limit=MAX_AUDIENCE, **kwargs)


def pick_channel(
    session: Session, company_id: str
) -> tuple[Contact | None, ContactChannel | None, str | None]:
    """``(contact, channel, None)`` or ``(None, None, reason)`` with reason ``no_mobile`` / ``opted_out``."""

    contacts = list(
        session.scalars(
            select(Contact)
            .options(selectinload(Contact.channels))
            .where(Contact.company_id == company_id)
            .order_by(Contact.is_decision_maker.desc(), Contact.created_at)
        )
    )
    tiers: dict[int, list[tuple[Contact, ContactChannel]]] = {0: [], 1: [], 2: []}
    blocked = 0
    for contact in contacts:
        for ch in contact.channels:
            if not wa_usable(ch.kind, ch.wa_exists):
                continue
            if contact.consent_status == "opted_out" or is_blocked(session, ch.value_e164, channel_jid(ch)):
                blocked += 1
                continue
            if ch.wa_exists is True and contact.is_decision_maker:
                tiers[0].append((contact, ch))
            elif ch.wa_exists is True:
                tiers[1].append((contact, ch))
            else:
                tiers[2].append((contact, ch))
    for tier in (0, 1, 2):
        if tiers[tier]:
            contact, ch = sorted(tiers[tier], key=lambda p: (not p[1].is_primary, p[1].created_at))[0]
            return contact, ch, None
    return None, None, "opted_out" if blocked else "no_mobile"


def build_recipients(
    session: Session, campaign: Campaign, company_ids: list[str], dedupe_days: int
) -> dict[str, Any]:
    """Replace the campaign's recipients with one row per company (``pending`` or ``excluded``)."""

    from app.campaigns.preflight import reason, recent_contact

    old_ids = list(
        session.scalars(select(CampaignRecipient.id).where(CampaignRecipient.campaign_id == campaign.id))
    )
    if old_ids:
        session.execute(delete(ScheduledSend).where(ScheduledSend.recipient_id.in_(old_ids)))
        session.execute(delete(CampaignRecipient).where(CampaignRecipient.id.in_(old_ids)))
    by_reason: dict[str, int] = {}
    included = 0
    seen: set[str] = set()
    for company_id in company_ids:
        if company_id in seen:
            continue
        seen.add(company_id)
        contact, channel, why = pick_channel(session, company_id)
        if why is None and recent_contact(
            session,
            company_id=company_id,
            jid=channel_jid(channel),
            days=dedupe_days,
            exclude_campaign_id=campaign.id,
        ):
            why = "recent_contact"
        if why is None:
            assert channel is not None and contact is not None
            reasons = [] if channel.wa_exists else [reason("unverified")]
            session.add(
                CampaignRecipient(
                    campaign_id=campaign.id,
                    company_id=company_id,
                    contact_id=contact.id,
                    contact_channel_id=channel.id,
                    status="pending",
                    preflight_json={
                        "color": "yellow" if reasons else "green",
                        "reasons": reasons,
                        "stage": "audience",
                    },
                )
            )
            included += 1
        else:
            by_reason[why] = by_reason.get(why, 0) + 1
            session.add(
                CampaignRecipient(
                    campaign_id=campaign.id,
                    company_id=company_id,
                    contact_id=contact.id if contact else None,
                    contact_channel_id=channel.id if channel else None,
                    status="excluded",
                    preflight_json={"color": "red", "reasons": [reason(why)], "excluded_reason": why},
                )
            )
    session.flush()
    return {
        "total": len(seen),
        "included": included,
        "excluded": sum(by_reason.values()),
        "by_reason": by_reason,
    }
