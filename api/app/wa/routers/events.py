"""Gateway webhook receiver ``POST /internal/wa/events`` (mounted at the root, not under /api).

* ``X-Gateway-Signature: sha256=<hex>`` = HMAC-SHA256 of ``<X-Gateway-Timestamp> + "." + <raw body>`` with
  ``webhook_secret`` (constant-time compare; the timestamp is signed, so a captured body cannot be replayed
  with a fresh timestamp) and the timestamp within 10 minutes, else 401.
* Deduplicated by ``X-Gateway-Event-Id`` (ring of 20 000 ids, the last 30 minutes persisted to
  ``data\\wa_seen_events.json`` so a restart does not reopen the window; handlers are idempotent too):
  duplicates get 200. Events for an account the CRM does not know get 200 ``ignored``.
* Unknown event types -> 200 (ignored). A database busy error -> 503 (the gateway retries). Any other
  handler error -> 422 ``event_failed``: the gateway retries it 5 times and then dead-letters it, so one bad
  payload cannot block an account's event lane forever.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import time
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError

from app.core.errors import AppError, error_body
from app.wa import events
from app.wa.state import seen_events

INTERNAL = True
MAX_SKEW_SECONDS = 600

log = logging.getLogger("app.wa.webhook")

router = APIRouter(prefix="/internal/wa", tags=["internal"], include_in_schema=False)


def signature_for(secret: str, raw: bytes, timestamp: str) -> str:
    signed = timestamp.encode("ascii", errors="replace") + b"." + raw
    return "sha256=" + hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()


def verify_signature(secret: str, raw: bytes, header: str | None, timestamp: str | None) -> bool:
    if not header or not secret or not timestamp:
        return False
    return hmac.compare_digest(signature_for(secret, raw, timestamp.strip()), header.strip())


def fresh(timestamp: str | None, now: float | None = None) -> bool:
    try:
        ts = float(timestamp or "")
    except ValueError:
        return False
    return abs((now if now is not None else time.time()) - ts) <= MAX_SKEW_SECONDS


@router.post("/events")
async def receive_event(request: Request) -> JSONResponse:
    raw = await request.body()
    secret = request.app.state.secrets.webhook_secret
    timestamp = request.headers.get("X-Gateway-Timestamp")
    if not verify_signature(secret, raw, request.headers.get("X-Gateway-Signature"), timestamp):
        raise AppError("invalid_signature", "توقيع البوابة غير صالح", 401)
    if not fresh(timestamp):
        raise AppError("stale_event", "توقيت الحدث خارج المهلة المسموحة", 401)
    try:
        event: Any = json.loads(raw)
    except ValueError:
        return JSONResponse(error_body("invalid_json", "حمولة غير صالحة"), status_code=400)
    if not isinstance(event, dict):
        return JSONResponse(error_body("invalid_json", "حمولة غير صالحة"), status_code=400)
    event_id = request.headers.get("X-Gateway-Event-Id") or event.get("event_id")
    if event_id and event_id in seen_events:
        return JSONResponse({"ok": True, "duplicate": True})
    try:
        result = await events.process_event(event)
    except OperationalError:
        log.warning("database busy while handling event %s; the gateway will retry", event_id)
        return JSONResponse(error_body("db_busy", "قاعدة البيانات مشغولة"), status_code=503)
    except Exception:  # noqa: BLE001 - see module docstring (retried 5 times, then dead-lettered)
        log.exception("gateway event %s (%s) failed", event_id, event.get("type"))
        return JSONResponse(error_body("event_failed", "تعذر معالجة الحدث"), status_code=422)
    seen_events.add(event_id)
    return JSONResponse(jsonable({"ok": True, **(result or {})}))


def jsonable(value: Any) -> Any:
    from fastapi.encoders import jsonable_encoder

    return jsonable_encoder(value)
