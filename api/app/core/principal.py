"""API tokens on ``/api/*``: ``Authorization: Bearer <token>``.

A pure ASGI middleware resolves the header once per request (read-only session, no write lock) and puts a
:class:`TokenPrincipal` on ``request.state.api_token``; every user dependency (``CurrentUser``,
``RequestCtx``, ``UnlockedCtx``, the WhatsApp ``WaUser`` and the AI ``AiUser``) returns it instead of a cookie
user. Rules:

* invalid, revoked or expired token -> 401 ``invalid_token`` (cookie auth is never tried for that request);
* scope ``intake`` -> only ``POST /api/intake/lead`` and
  ``GET /api/health`` (403 ``token_scope`` elsewhere); ``read`` -> GET/HEAD/OPTIONS only (403
  ``token_read_only``); ``write`` -> every method (and the intake);
* a token is never an admin (role ``operator``): admin-only routes answer 403 as for an operator;
* which scope reaches which route is one declarative table, complete over the OpenAPI document
  (``app.core.token_routes``): whatever the scope, 403 ``token_forbidden`` for its ``NEVER`` rows (people-only
  areas and what a leaked website key must never do) and for any path the table does not know (fail closed);
* the audit log records the actor as ``token:<name>`` (``audit_log.actor_label``; ``actor_user_id`` is null).

``last_used_at`` is written at most once a minute per token, before the request runs (never while a request
holds the write lock: the touch is skipped when the lock is busy).
"""

from __future__ import annotations

import hashlib
import logging
import secrets
import threading
import time
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import select
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from app.core import token_routes
from app.core.errors import error_body
from app.core.time import ensure_utc, now_utc

log = logging.getLogger("app.tokens")

TOKEN_PREFIX = "sai_"
SCOPES = ("intake", "read", "write")
DEFAULT_SCOPES = ("intake",)
READ_METHODS = token_routes.READ_METHODS
TOUCH_SECONDS = 60.0

# The actor label of the current request (``token:<name>``); read by ``app.services.audit``.
ACTOR_LABEL: ContextVar[str | None] = ContextVar("salesai_actor_label", default=None)

_touched: dict[str, float] = {}
_touch_lock = threading.Lock()


@dataclass(frozen=True)
class TokenPrincipal:
    """Stands in for a ``User`` in route dependencies. ``id`` is None: no user row acts."""

    token_id: str
    name: str
    scopes: tuple[str, ...] = DEFAULT_SCOPES
    id: None = None
    role: str = "operator"
    is_active: bool = True
    email: str = ""
    last_login_at: datetime | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    @property
    def label(self) -> str:
        return f"token:{self.name}"[:100]

    @property
    def is_token(self) -> bool:
        return True

    def can_write(self) -> bool:
        return "write" in self.scopes

    def can_intake(self) -> bool:
        return "intake" in self.scopes or "write" in self.scopes


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_token() -> str:
    return TOKEN_PREFIX + secrets.token_urlsafe(32)


def token_principal(request: Any) -> TokenPrincipal | None:
    state = getattr(request, "state", None)
    value = getattr(state, "api_token", None) if state is not None else None
    return value if isinstance(value, TokenPrincipal) else None


def normalize_scopes(scopes: Any) -> tuple[str, ...]:
    """``write`` implies ``read``; ``read`` and ``intake`` may be combined; nothing known = ``intake``."""

    values = {str(s).strip().lower() for s in (scopes or []) if str(s).strip()}
    if "write" in values:
        return ("read", "write")
    out = tuple(s for s in SCOPES if s in values)
    return out or DEFAULT_SCOPES


def token_refusal(path: str, method: str, scopes: tuple[str, ...]) -> tuple[str, str] | None:
    """``(code, message_ar)`` when a token with ``scopes`` may not call ``method path`` (403), else None."""

    method = method.upper()
    decision = token_routes.decision_for(method, path)
    if token_routes.allowed(decision, method, scopes):
        return None
    if decision == token_routes.NEVER:
        return "token_forbidden", "هذا الإجراء متاح للمستخدمين فقط وليس لمفاتيح الواجهة البرمجية"
    if "read" in scopes:
        return "token_read_only", "المفتاح للقراءة فقط"
    return "token_scope", "هذا المفتاح مخصص لاستقبال طلبات الموقع فقط"


def lookup(raw: str) -> TokenPrincipal | None:
    """Resolve a plain token (read-only session); touches ``last_used_at`` at most once a minute."""

    from app.db.session import read_session
    from app.models.integrations import ApiToken

    raw = (raw or "").strip()
    if not raw or len(raw) > 200:
        return None
    with read_session() as s:
        row = s.scalar(select(ApiToken).where(ApiToken.token_hash == hash_token(raw)))
        if row is None or not row.is_active:
            return None
        if row.expires_at is not None and ensure_utc(row.expires_at) <= now_utc():
            return None
        principal = TokenPrincipal(token_id=row.id, name=row.name, scopes=normalize_scopes(row.scopes_json))
    _touch(principal.token_id)
    return principal


def _touch(token_id: str) -> None:
    from app.db.session import write_lock, write_session
    from app.models.integrations import ApiToken

    now = time.monotonic()
    with _touch_lock:
        last = _touched.get(token_id)
        if last is not None and now - last < TOUCH_SECONDS:
            return
        _touched[token_id] = now
    if not write_lock.acquire(timeout=0.5):
        with _touch_lock:
            _touched.pop(token_id, None)  # try again on the next request
        return
    write_lock.release()
    try:
        with write_session() as s:
            row = s.get(ApiToken, token_id)
            if row is not None:
                row.last_used_at = now_utc()
    except Exception:  # noqa: BLE001 - bookkeeping must never fail a request
        log.exception("could not record the use of api token %s", token_id)


def reset_touch_cache() -> None:
    with _touch_lock:
        _touched.clear()


class ApiTokenMiddleware:
    """Resolves ``Authorization: Bearer`` on ``/api/*`` (see the module docstring)."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope.get("type") != "http" or not str(scope.get("path", "")).startswith("/api/"):
            await self.app(scope, receive, send)
            return
        header = ""
        for key, value in scope.get("headers") or []:
            if key == b"authorization":
                header = value.decode("latin-1")
                break
        if not header[:7].lower() == "bearer ":
            await self.app(scope, receive, send)
            return
        principal = await run_in_threadpool(lookup, header[7:])
        if principal is None:
            response = JSONResponse(
                error_body("invalid_token", "مفتاح الواجهة البرمجية غير صالح أو منتهي أو موقوف"),
                status_code=401,
            )
            await response(scope, receive, send)
            return
        path = str(scope.get("path", ""))
        method = str(scope.get("method", "GET")).upper()
        refusal = token_refusal(path.rstrip("/") or path, method, principal.scopes)
        if refusal is not None:
            response = JSONResponse(error_body(*refusal), status_code=403)
            await response(scope, receive, send)
            return
        scope.setdefault("state", {})["api_token"] = principal
        scope["state"]["user_id"] = principal.label
        reset = ACTOR_LABEL.set(principal.label)
        try:
            await self.app(scope, receive, send)
        finally:
            ACTOR_LABEL.reset(reset)
