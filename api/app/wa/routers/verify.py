"""Verify numbers on WhatsApp: one channel, or many in one call (chunked through the gateway)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from app.schemas.common import ERROR_RESPONSES
from app.wa import verify
from app.wa.db import WaCtx
from app.wa.schemas import CheckIn, CheckOut, CheckResultOut

router = APIRouter(tags=["whatsapp"], responses=ERROR_RESPONSES)


@router.post("/contacts/{contact_id}/channels/{channel_id}/verify", response_model=CheckResultOut)
async def verify_channel(
    contact_id: str, channel_id: str, ctx: WaCtx, account_id: str | None = None
) -> dict[str, Any]:
    """Updates ``wa_jid``, ``wa_checked_at``, ``wa_exists`` (and ``wa_business_name`` when WhatsApp has one).
    Any phone number (mobile, 920, landline) can be checked; a non-phone channel: 400 ``not_mobile``.
    No connected account: 409 ``wa_not_connected``."""

    return await verify.verify_one(contact_id, channel_id, account_id)


@router.post("/wa/check", response_model=CheckOut)
async def check_channels(body: CheckIn, ctx: WaCtx) -> dict[str, Any]:
    """Bulk verification; non-phone channels (e-mail, LinkedIn) come back with ``error: not_mobile``
    (not a request failure)."""

    return await verify.verify_channels(body.channel_ids, body.account_id)
