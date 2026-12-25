"""Verify phone numbers on WhatsApp (gateway ``check`` + best-effort business profile)."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import AppError, conflict, not_found
from app.core.time import now_utc
from app.db import fts
from app.models.contacts import Contact, ContactChannel
from app.models.whatsapp import WaAccount
from app.services.wa_eligibility import is_checkable
from app.wa.db import run_read, run_write
from app.wa.gateway import GatewayError, GatewayUnavailable, get_client

log = logging.getLogger("app.wa.verify")

CHUNK = 100
NOT_MOBILE = ("not_mobile", "ليست رقم هاتف؛ لا يمكن التحقق منها في واتساب")


def pick_account(session: Session, account_id: str | None) -> str:
    if account_id:
        a = session.get(WaAccount, account_id)
        if a is None:
            raise not_found("حساب واتساب", {"id": account_id})
        if a.status != "connected":
            raise conflict("wa_not_connected", "حساب واتساب غير متصل", {"account_id": a.id})
        return a.id
    rows = list(
        session.scalars(
            select(WaAccount)
            .where(WaAccount.status == "connected")
            .order_by(WaAccount.is_default.desc(), WaAccount.created_at)
        )
    )
    if not rows:
        raise conflict("wa_not_connected", "لا يوجد حساب واتساب متصل")
    return rows[0].id


def _load(session: Session, channel_ids: list[str], account_id: str | None) -> dict[str, Any]:
    account = pick_account(session, account_id)
    rows = {
        c.id: c for c in session.scalars(select(ContactChannel).where(ContactChannel.id.in_(channel_ids)))
    }
    items = []
    for cid in dict.fromkeys(channel_ids):
        ch = rows.get(cid)
        if ch is None:
            items.append({"channel_id": cid, "error": "not_found"})
        elif not is_checkable(ch.kind) or not ch.value_e164:
            items.append(
                {
                    "channel_id": cid,
                    "contact_id": ch.contact_id,
                    "phone": ch.value_e164,
                    "error": "not_mobile",
                }
            )
        else:
            items.append({"channel_id": cid, "contact_id": ch.contact_id, "phone": ch.value_e164})
    return {"account_id": account, "items": items}


def _store(session: Session, results: list[dict[str, Any]]) -> None:
    now = now_utc()
    touched: set[str] = set()
    for r in results:
        if r.get("error") or r.get("exists") is None:
            continue
        ch = session.get(ContactChannel, r["channel_id"])
        if ch is None:
            continue
        ch.wa_checked_at = now
        ch.wa_exists = bool(r["exists"])
        if r["exists"]:
            ch.wa_jid = r.get("jid") or ch.wa_jid
            if r.get("business_name"):
                ch.wa_business_name = str(r["business_name"])[:200]
        touched.add(ch.contact_id)
    for contact_id in touched:
        contact = session.scalar(
            select(Contact).options(selectinload(Contact.channels)).where(Contact.id == contact_id)
        )
        if contact is not None:
            fts.reindex_contact(session, contact)


async def verify_channels(channel_ids: list[str], account_id: str | None = None) -> dict[str, Any]:
    loaded = await run_read(_load, channel_ids, account_id)
    account = loaded["account_id"]
    items: list[dict[str, Any]] = loaded["items"]
    todo = [i for i in items if not i.get("error")]
    client = get_client()
    for start in range(0, len(todo), CHUNK):
        chunk = todo[start : start + CHUNK]
        try:
            answers = await client.check(account, [i["phone"] for i in chunk])
        except GatewayUnavailable:
            raise
        except GatewayError as exc:
            for i in chunk:
                i["error"] = exc.code
            continue
        for i, answer in zip(chunk, answers, strict=False):
            if answer.get("error") or answer.get("exists") is None:
                i["error"] = answer.get("error") or "check_failed"
                continue
            i["exists"] = bool(answer.get("exists"))
            i["jid"] = answer.get("jid")
    for i in todo:
        if i.get("exists") and i.get("jid"):
            try:
                profile = await client.profile(account, i["jid"])
                i["business_name"] = (profile or {}).get("business_name") or None
            except GatewayError as exc:  # tolerant: the number is verified either way
                log.info("profile lookup failed for %s: %s", i["channel_id"], exc.code)
    await run_write(_store, items)
    return {
        "account_id": account,
        "results": items,
        "checked": sum(1 for i in items if i.get("exists") is not None),
        "exists": sum(1 for i in items if i.get("exists") is True),
        "not_exists": sum(1 for i in items if i.get("exists") is False),
        "errors": sum(1 for i in items if i.get("error")),
    }


def _check_single(session: Session, contact_id: str, channel_id: str) -> None:
    ch = session.get(ContactChannel, channel_id)
    if ch is None or ch.contact_id != contact_id:
        raise AppError("not_found", "وسيلة التواصل غير موجودة", 404, {"id": channel_id})
    if not is_checkable(ch.kind) or not ch.value_e164:  # every phone type can be on WhatsApp
        raise AppError(*NOT_MOBILE, 400, {"kind": ch.kind})


async def verify_one(contact_id: str, channel_id: str, account_id: str | None = None) -> dict[str, Any]:
    await run_read(_check_single, contact_id, channel_id)
    result = await verify_channels([channel_id], account_id)
    return result["results"][0] | {"account_id": result["account_id"]}
