"""Outbound webhooks: admin CRUD, the signed delivery, the retry schedule and the background worker.

Request: ``POST <url>`` with the JSON envelope ``{id, event, occurred_at, data}`` and headers
``X-SalesAI-Event``, ``X-SalesAI-Delivery``, ``X-SalesAI-Timestamp`` (unix seconds) and
``X-SalesAI-Signature: sha256=<hex>`` = HMAC-SHA256(secret, ``<timestamp>.<raw body>``). A 2xx answer
delivers; anything else (or no answer within 10 s) is retried after 2, 5, 15 and 60 minutes, then the
delivery is ``failed`` (5 attempts in all). The worker wakes every few seconds and right after a commit that
queued a delivery.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import ipaddress
import json
import logging
import os
import secrets
import time
from datetime import timedelta
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.core import netguard
from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.ids import new_id
from app.core.time import ensure_utc, now_utc
from app.db.session import read_session, write_session
from app.integrations.events import EVENTS, TEST_EVENT, envelope
from app.models.integrations import OutboundWebhook, WebhookDelivery
from app.services import audit

log = logging.getLogger("app.integrations.webhooks")

RETRY_MINUTES = (2, 5, 15, 60)
MAX_ATTEMPTS = len(RETRY_MINUTES) + 1
TIMEOUT_SECONDS = 10.0
POLL_SECONDS = 5.0
BATCH = 20
WEBHOOK_FIELDS = ("url", "events_json", "is_active", "is_local", "allow_private")
_WAKE_KEY = "webhook_wake"

_wake: asyncio.Event | None = None
_loop: asyncio.AbstractEventLoop | None = None
_task: asyncio.Task[None] | None = None
_transport: httpx.AsyncBaseTransport | None = None  # tests install an httpx.MockTransport
# ``None`` = the background worker delivers, except while pytest runs (tests call ``deliver_due`` themselves)
AUTO_DELIVER: bool | None = None


def worker_active() -> bool:
    if AUTO_DELIVER is not None:
        return AUTO_DELIVER
    return "PYTEST_CURRENT_TEST" not in os.environ


# --------------------------------------------------------------------------------------------------------
# Signing
# --------------------------------------------------------------------------------------------------------
def sign(secret: str, timestamp: str, body: bytes) -> str:
    mac = hmac.new(secret.encode("utf-8"), timestamp.encode("ascii") + b"." + body, hashlib.sha256)
    return "sha256=" + mac.hexdigest()


def verify(secret: str, timestamp: str, body: bytes, signature: str) -> bool:
    """For subscribers (and tests): constant-time check of ``X-SalesAI-Signature``."""

    return hmac.compare_digest(sign(secret, timestamp, body), signature or "")


def body_bytes(payload: dict[str, Any]) -> bytes:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str).encode("utf-8")


def headers_for(webhook: OutboundWebhook, delivery_id: str, event_name: str, body: bytes) -> dict[str, str]:
    ts = str(int(time.time()))
    return {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "AI-Sales-CRM-Webhook/1",
        "X-SalesAI-Event": event_name,
        "X-SalesAI-Delivery": delivery_id,
        "X-SalesAI-Timestamp": ts,
        "X-SalesAI-Signature": sign(webhook.secret, ts, body),
    }


# --------------------------------------------------------------------------------------------------------
# CRUD
# --------------------------------------------------------------------------------------------------------
# a webhook POSTs from the API's machine, so its URL is checked. Credentials in the URL are
# refused (they would sit in the database and every backup); link-local / cloud-metadata ranges are refused
# unless the admin sets ``allow_private``; loopback and private ranges are allowed (a local n8n is a real use)
# but the webhook is marked ``is_local`` and the settings page shows a warning.
METADATA_NETWORKS = (
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("fd00::/8"),
    ipaddress.ip_network("fe80::/10"),
)


def address_class(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> str:
    """``invalid`` (unspecified / multicast), ``metadata`` (link-local, fd00::/8), ``local`` (loopback,
    private ranges) or ``public``."""

    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if ip.is_unspecified or ip.is_multicast:
        return "invalid"
    if any(ip in net for net in METADATA_NETWORKS if net.version == ip.version):
        return "metadata"
    if ip.is_loopback or ip.is_private:
        return "local"  # before ``is_reserved``: ::1 lies in the reserved ::/8
    if ip.is_reserved:
        return "invalid"
    return "public"


def classify_host(host: str) -> str:
    """``address_class`` of an IP literal; names: ``localhost`` / ``*.localhost`` / ``*.local`` and
    single-label intranet names are ``local``, everything else ``public`` (checked again at delivery time)."""

    host = (host or "").strip().lower().rstrip(".")
    single_label = "." not in host and ":" not in host
    if host == "localhost" or host.endswith((".localhost", ".local")) or single_label:
        return "local"
    try:
        return address_class(ipaddress.ip_address(host))
    except ValueError:
        return "public"


def check_url(url: str, allow_private: bool = False) -> tuple[str, bool]:
    """``(url, is_local)`` or 422: not http(s), credentials in the URL, a link-local / metadata address
    (unless ``allow_private``) or an unusable address."""

    url = (url or "").strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise AppError("invalid_url", "عنوان الويب هوك يجب أن يبدأ بـ http:// أو https://", 422, {"url": url})
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise AppError(
            "url_credentials",
            "لا تضع اسم مستخدم أو كلمة مرور داخل عنوان الويب هوك؛ يُوقَّع كل طلب بالسر المشترك",
            422,
        )
    kind = classify_host(parsed.hostname)
    if kind == "invalid":
        raise AppError("invalid_url", "عنوان الويب هوك غير صالح", 422, {"host": parsed.hostname})
    if kind == "metadata" and not allow_private:
        raise AppError(
            "url_not_allowed",
            "هذا العنوان داخلي محجوز (link-local أو عنوان بيانات السحابة)؛ "
            "فعّل السماح بالعناوين الخاصة إن كان مقصوداً",
            422,
            {"host": parsed.hostname},
        )
    return url, kind in ("local", "metadata")


def _check_url(url: str) -> str:
    return check_url(url)[0]


async def blocked_at_delivery(webhook: OutboundWebhook) -> str | None:
    """Resolve the host right before a delivery: a name that now points at a link-local / metadata address is
    not called (unless ``allow_private``). Errors resolving are left to the HTTP client."""

    if getattr(webhook, "allow_private", False):
        return None
    host = urlparse(webhook.url).hostname or ""
    try:
        ipaddress.ip_address(host)
        return None  # a literal was checked when the webhook was saved
    except ValueError:
        pass
    try:
        infos = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(host, None), 3.0)
    except Exception:  # noqa: BLE001 - unresolvable: the request itself will fail and be retried
        return None
    for info in infos:
        try:
            ip = ipaddress.ip_address(str(info[4][0]).split("%", 1)[0])
        except ValueError:
            continue
        if address_class(ip) in ("metadata", "invalid"):
            return f"blocked_address: {host} -> {ip}"
    return None


def _check_events(events: list[str] | None) -> list[str]:
    values = [str(e).strip() for e in (events or []) if str(e).strip()]
    unknown = [e for e in values if e not in EVENTS and e != "*"]
    if unknown:
        raise AppError(
            "invalid_events", "أحداث غير معروفة", 422, {"unknown": unknown, "allowed": sorted(EVENTS)}
        )
    if not values:
        raise AppError("invalid_events", "اختر حدثًا واحدًا على الأقل", 422, {"allowed": sorted(EVENTS)})
    return list(dict.fromkeys(values))


def get_webhook(session: Session, webhook_id: str) -> OutboundWebhook:
    row = session.get(OutboundWebhook, webhook_id)
    if row is None:
        raise AppError("not_found", "الويب هوك غير موجود", 404, {"id": webhook_id})
    return row


def list_webhooks(session: Session) -> list[OutboundWebhook]:
    return list(session.scalars(select(OutboundWebhook).order_by(OutboundWebhook.created_at)))


def create_webhook(session: Session, ctx: Ctx, data: dict[str, Any]) -> OutboundWebhook:
    allow_private = bool(data.get("allow_private"))
    url, is_local = check_url(data["url"], allow_private)
    row = OutboundWebhook(
        url=url,
        secret=(data.get("secret") or "").strip() or secrets.token_urlsafe(32),
        events_json=_check_events(data.get("events")),
        is_active=bool(data.get("is_active", True)),
        created_by=ctx.user_id,
        failures=0,
        is_local=is_local,
        allow_private=allow_private,
    )
    session.add(row)
    session.flush()
    audit.record_ctx(
        session, ctx, "webhook.create", "webhook", row.id, None, audit.snapshot(row, WEBHOOK_FIELDS)
    )
    return row


def update_webhook(session: Session, ctx: Ctx, webhook_id: str, data: dict[str, Any]) -> OutboundWebhook:
    row = get_webhook(session, webhook_id)
    before = audit.snapshot(row, WEBHOOK_FIELDS)
    if data.get("url") is not None or data.get("allow_private") is not None:
        allow_private = (
            bool(data["allow_private"]) if data.get("allow_private") is not None else bool(row.allow_private)
        )
        row.url, row.is_local = check_url(data.get("url") or row.url, allow_private)
        row.allow_private = allow_private
    if data.get("events") is not None:
        row.events_json = _check_events(data["events"])
    if data.get("is_active") is not None:
        row.is_active = bool(data["is_active"])
        if row.is_active:
            row.failures = 0
    if data.get("rotate_secret"):
        row.secret = secrets.token_urlsafe(32)
    session.flush()
    after = audit.snapshot(row, WEBHOOK_FIELDS)
    if data.get("rotate_secret"):
        after["secret_rotated"] = True
    audit.record_change(session, ctx, "webhook.update", "webhook", row.id, before, after)
    return row


def delete_webhook(session: Session, ctx: Ctx, webhook_id: str) -> None:
    row = get_webhook(session, webhook_id)
    audit.record_ctx(
        session, ctx, "webhook.delete", "webhook", row.id, audit.snapshot(row, WEBHOOK_FIELDS), None
    )
    session.delete(row)
    session.flush()


def deliveries(session: Session, webhook_id: str, limit: int = 50) -> list[WebhookDelivery]:
    return list(
        session.scalars(
            select(WebhookDelivery)
            .where(WebhookDelivery.webhook_id == webhook_id)
            .order_by(WebhookDelivery.created_at.desc(), WebhookDelivery.id.desc())
            .limit(limit)
        )
    )


# --------------------------------------------------------------------------------------------------------
# Delivery
# --------------------------------------------------------------------------------------------------------
async def post(
    webhook: OutboundWebhook, delivery_id: str, event_name: str, payload: dict[str, Any]
) -> tuple[int | None, str | None]:
    """Send one request; returns ``(status_code, error)`` (error None on a 2xx answer)."""

    body = body_bytes(payload)
    if _transport is None:
        blocked = await blocked_at_delivery(webhook)
        if blocked:
            return None, blocked
    try:
        transport = netguard.transport_for(webhook.url, _transport)  # tests never reach a live service
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, transport=transport) as client:
            r = await client.post(
                webhook.url, content=body, headers=headers_for(webhook, delivery_id, event_name, body)
            )
    except httpx.HTTPError as exc:
        return None, f"{type(exc).__name__}: {exc}"[:500]
    if 200 <= r.status_code < 300:
        return r.status_code, None
    return r.status_code, f"HTTP {r.status_code}"


def _record(delivery_id: str, code: int | None, error: str | None) -> dict[str, Any]:
    with write_session() as s:
        d = s.get(WebhookDelivery, delivery_id)
        if d is None:
            return {}
        wh = s.get(OutboundWebhook, d.webhook_id)
        now = now_utc()
        d.attempts = (d.attempts or 0) + 1
        d.response_code = code
        d.last_error = error
        if error is None:
            d.status = "delivered"
            d.delivered_at = now
            d.next_attempt_at = None
        elif d.attempts >= MAX_ATTEMPTS:
            d.status = "failed"
            d.next_attempt_at = None
        else:
            d.status = "pending"
            d.next_attempt_at = now + timedelta(minutes=RETRY_MINUTES[d.attempts - 1])
        if wh is not None:
            wh.last_status = (str(code) if code is not None else (error or ""))[:100]
            if error is None:
                wh.last_delivered_at = now
                wh.failures = 0
            else:
                wh.failures = (wh.failures or 0) + 1
        return {"status": d.status, "attempts": d.attempts, "next_attempt_at": d.next_attempt_at}


def _due(now: Any, limit: int) -> list[tuple[WebhookDelivery, OutboundWebhook]]:
    with read_session() as s:
        rows = s.execute(
            select(WebhookDelivery, OutboundWebhook)
            .join(OutboundWebhook, OutboundWebhook.id == WebhookDelivery.webhook_id)
            .where(
                WebhookDelivery.status == "pending",
                WebhookDelivery.next_attempt_at <= now,
                OutboundWebhook.is_active.is_(True),
            )
            .order_by(WebhookDelivery.next_attempt_at, WebhookDelivery.id)
            .limit(limit)
        ).all()
        out = [(d, wh) for d, wh in rows]
        s.expunge_all()  # a webhook with several due deliveries is one object: detach everything once
        return out


async def deliver_due(now: Any = None, limit: int = BATCH) -> int:
    """Send every due delivery once; returns how many were attempted."""

    now = now or now_utc()
    rows = await asyncio.to_thread(_due, now, limit)
    for d, wh in rows:
        code, error = await post(wh, d.id, d.event, d.payload_json or {})
        await asyncio.to_thread(_record, d.id, code, error)
        if error:
            log.info("webhook %s delivery %s (%s) failed: %s", wh.id, d.id, d.event, error)
    return len(rows)


async def send_test(webhook_id: str, ctx: Ctx) -> dict[str, Any]:
    """``POST /api/webhooks/{id}/test``: a ``webhook.test`` event sent now (recorded as a delivery)."""

    def create() -> tuple[OutboundWebhook, str, dict[str, Any]]:
        with write_session() as s:
            wh = get_webhook(s, webhook_id)
            delivery_id = new_id()
            payload = envelope(
                delivery_id, TEST_EVENT, {"message": "اختبار من AI Sales CRM", "webhook_id": wh.id}
            )
            s.add(
                WebhookDelivery(
                    id=delivery_id,
                    webhook_id=wh.id,
                    event=TEST_EVENT,
                    payload_json=payload,
                    status="pending",
                    attempts=0,
                    next_attempt_at=None,  # the worker leaves it alone; sent below
                )
            )
            audit.record_ctx(s, ctx, "webhook.test", "webhook", wh.id, None, {"delivery_id": delivery_id})
            s.flush()
            s.expunge(wh)
            return wh, delivery_id, payload

    wh, delivery_id, payload = await asyncio.to_thread(create)
    code, error = await post(wh, delivery_id, TEST_EVENT, payload)

    def finish() -> None:
        with write_session() as s:
            d = s.get(WebhookDelivery, delivery_id)
            row = s.get(OutboundWebhook, wh.id)
            if d is None:
                return
            d.attempts = 1
            d.response_code = code
            d.last_error = error
            d.status = "delivered" if error is None else "failed"
            d.delivered_at = now_utc() if error is None else None
            if row is not None:
                row.last_status = (str(code) if code is not None else (error or ""))[:100]
                if error is None:
                    row.last_delivered_at = now_utc()
                    row.failures = 0
                else:
                    row.failures = (row.failures or 0) + 1  # like a real delivery

    await asyncio.to_thread(finish)
    return {"delivered": error is None, "response_code": code, "error": error, "delivery_id": delivery_id}


# --------------------------------------------------------------------------------------------------------
# Worker
# --------------------------------------------------------------------------------------------------------
def wake() -> None:
    loop, ev = _loop, _wake
    if loop is None or ev is None or loop.is_closed():
        return
    try:
        loop.call_soon_threadsafe(ev.set)
    except RuntimeError:
        pass


def wake_after_commit(session: Session) -> None:
    session.info[_WAKE_KEY] = True


@event.listens_for(Session, "after_commit")
def _wake_on_commit(session: Session) -> None:
    if session.info.pop(_WAKE_KEY, None):
        wake()


@event.listens_for(Session, "after_rollback")
def _drop_wake(session: Session) -> None:
    session.info.pop(_WAKE_KEY, None)


async def _run() -> None:
    assert _wake is not None
    while True:
        try:
            if worker_active():
                await deliver_due()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - keep the worker alive
            log.exception("webhook delivery round failed")
        try:
            await asyncio.wait_for(_wake.wait(), POLL_SECONDS)
        except TimeoutError:
            pass
        _wake.clear()


async def start() -> None:
    global _wake, _loop, _task
    _loop = asyncio.get_running_loop()
    _wake = asyncio.Event()
    _task = _loop.create_task(_run())


async def stop() -> None:
    global _wake, _loop, _task
    task = _task
    _task = None
    if task is not None:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    _wake = None
    _loop = None


def schedule(delivery: WebhookDelivery) -> Any:
    """When ``delivery`` is due next (for the API)."""

    return ensure_utc(delivery.next_attempt_at) if delivery.next_attempt_at else None
