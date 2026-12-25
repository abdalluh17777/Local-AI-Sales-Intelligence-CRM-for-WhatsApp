"""HTTP client for the Node WhatsApp gateway (``gateway/``, SPEC section 5) plus its health check.

* One ``httpx.AsyncClient`` per event loop (``get_client()``), header ``X-Gateway-Token`` from
  ``data/secrets.json`` (shared with the gateway; never regenerated here), timeouts 90 s (210 s for media).
* Typed errors: every gateway failure is a ``GatewayError`` (an ``AppError``, so routes can let it
  propagate): ``GatewayUnavailable`` (503 ``gateway_unavailable``: connection refused, network timeout),
  ``GatewayNotConnected`` (409 ``wa_not_connected``), ``GatewaySendTimeout`` (504 ``send_timeout``: the
  message may or may not have gone out -- never resend blindly; wait for ``message.status``).
* ``client.send_lock(account_id)``: never send concurrently on one account.
* Tests install a fake with ``set_client(fake)`` and remove it with ``set_client(None)``.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import weakref
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from sqlalchemy import select

from app.core import health, netguard, plugins
from app.core.config import get_settings, load_secrets
from app.core.errors import AppError

log = logging.getLogger("app.wa.gateway")

DEFAULT_TIMEOUT = 90.0
MEDIA_TIMEOUT = 210.0
HEALTH_TIMEOUT = 0.9  # the health registry gives each check 1.5 s; leave room for the DB snapshot


# --------------------------------------------------------------------------------------------------------
# Errors
# --------------------------------------------------------------------------------------------------------
class GatewayError(AppError):
    """A gateway call failed. ``gateway_code`` / ``gateway_status`` keep what the gateway said."""

    def __init__(
        self,
        code: str,
        message_ar: str,
        status: int = 502,
        detail: Any = None,
        *,
        gateway_status: int | None = None,
        gateway_code: str | None = None,
    ) -> None:
        super().__init__(code, message_ar, status, detail)
        self.gateway_status = gateway_status
        self.gateway_code = gateway_code


class GatewayUnavailable(GatewayError):
    def __init__(self, detail: Any = None) -> None:
        super().__init__("gateway_unavailable", "بوابة واتساب غير متاحة", 503, detail)


class GatewayNotConnected(GatewayError):
    def __init__(self, detail: Any = None) -> None:
        super().__init__(
            "wa_not_connected",
            "حساب واتساب غير متصل",
            409,
            detail,
            gateway_status=503,
            gateway_code="not_connected",
        )


class GatewaySendTimeout(GatewayError):
    def __init__(self, detail: Any = None) -> None:
        super().__init__(
            "send_timeout",
            "انتهت مهلة الإرسال؛ قد تكون الرسالة أُرسلت، انتظر إشعار الحالة",
            504,
            detail,
            gateway_status=504,
            gateway_code="send_timeout",
        )


# gateway code -> (http status for our API, our code, Arabic message)
_ERRORS: dict[str, tuple[int, str, str]] = {
    "account_not_found": (404, "wa_account_not_found", "حساب واتساب غير موجود في البوابة"),
    "not_found": (404, "gateway_not_found", "المورد غير موجود في بوابة واتساب"),
    "account_exists": (409, "wa_account_exists", "الحساب موجود في البوابة"),
    "account_busy": (409, "wa_account_busy", "افصل الحساب أو سجّل الخروج أولاً"),
    "already_connected": (409, "wa_already_connected", "الحساب متصل بالفعل"),
    "already_paired": (409, "wa_already_paired", "الحساب مربوط بالفعل"),
    "invalid_request": (400, "wa_invalid_request", "طلب غير صالح لبوابة واتساب"),
    "invalid_json": (400, "wa_invalid_request", "طلب غير صالح لبوابة واتساب"),
    "media_path_not_allowed": (400, "media_path_not_allowed", "مسار الملف غير مسموح"),
    "media_not_found": (400, "media_not_found", "الملف غير موجود"),
    "media_too_large": (400, "media_too_large", "الملف أكبر من المسموح"),
    "payload_too_large": (400, "wa_invalid_request", "الطلب أكبر من المسموح"),
    "unauthorized": (502, "gateway_unauthorized", "رمز بوابة واتساب غير صحيح"),
    "wa_error": (502, "wa_error", "رفض واتساب الطلب"),
    "pairing_unavailable": (504, "pairing_unavailable", "تعذر إنشاء رمز الربط، حاول مرة أخرى"),
    "client_closed": (504, "send_timeout", "انتهت مهلة الإرسال"),
}


def error_from_response(response: httpx.Response, *, sending: bool = False) -> GatewayError:
    try:
        body = response.json()
        err = body.get("error") or {}
        code = str(err.get("code") or "")
        message = str(err.get("message") or "")
    except (ValueError, AttributeError):
        code, message = "", response.text[:200]
    detail = {
        "gateway_status": response.status_code,
        "gateway_code": code or None,
        "message": message or None,
    }
    if code == "not_connected" or (response.status_code == 503 and not code):
        return GatewayNotConnected(detail)
    if code in ("send_timeout", "client_closed") or (sending and response.status_code == 504):
        return GatewaySendTimeout(detail)
    status, our_code, message_ar = _ERRORS.get(
        code, (502 if response.status_code >= 500 else 400, "gateway_error", "خطأ من بوابة واتساب")
    )
    return GatewayError(
        our_code, message_ar, status, detail, gateway_status=response.status_code, gateway_code=code or None
    )


# --------------------------------------------------------------------------------------------------------
# Client
# --------------------------------------------------------------------------------------------------------
class GatewayClient:
    """One method per gateway route. All methods raise ``GatewayError`` subclasses on failure."""

    def __init__(
        self,
        base_url: str,
        token: str,
        *,
        timeout: float = DEFAULT_TIMEOUT,
        media_timeout: float = MEDIA_TIMEOUT,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.media_timeout = media_timeout
        self._http = httpx.AsyncClient(
            base_url=self.base_url,
            headers={"X-Gateway-Token": token},
            timeout=timeout,
            transport=netguard.transport_for(self.base_url, transport),  # tests never reach a live gateway
            verify=False,  # plain HTTP on loopback: skip building a CA context (blocks the loop ~60 ms)
        )
        self._send_locks: dict[str, asyncio.Lock] = {}

    def send_lock(self, account_id: str) -> asyncio.Lock:
        lock = self._send_locks.get(account_id)
        if lock is None:
            lock = self._send_locks[account_id] = asyncio.Lock()
        return lock

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json: Any = None,
        timeout: float | None = None,
        sending: bool = False,
    ) -> Any:
        try:
            response = await self._http.request(method, path, json=json, timeout=timeout or self.timeout)
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as exc:
            raise GatewayUnavailable({"reason": type(exc).__name__, "message": str(exc)[:200]}) from exc
        except httpx.HTTPError as exc:
            if sending:
                # the request reached the gateway: the message may have been sent, never resend blindly
                raise GatewaySendTimeout({"reason": type(exc).__name__}) from exc
            raise GatewayUnavailable({"reason": type(exc).__name__, "message": str(exc)[:200]}) from exc
        if response.status_code >= 400:
            raise error_from_response(response, sending=sending)
        if response.status_code == 204 or not response.content:
            return None
        try:
            return response.json()
        except ValueError:
            return None

    @staticmethod
    def _acc(account_id: str) -> str:
        return f"/accounts/{quote(str(account_id), safe='')}"

    # -- process --------------------------------------------------------------------------------------------
    async def health(self, timeout: float = HEALTH_TIMEOUT) -> dict[str, Any]:
        return await self._request("GET", "/health", timeout=timeout)

    async def flush_outbox(self) -> dict[str, Any] | None:
        return await self._request("POST", "/outbox/flush", json={}, timeout=10.0)

    # -- accounts -------------------------------------------------------------------------------------------
    async def list_accounts(self, timeout: float | None = None) -> list[dict[str, Any]]:
        return await self._request("GET", "/accounts", timeout=timeout) or []

    async def create_account(self, label: str, account_id: str) -> dict[str, Any]:
        return await self._request("POST", "/accounts", json={"label": label, "id": account_id})

    async def get_account(self, account_id: str) -> dict[str, Any]:
        return await self._request("GET", self._acc(account_id))

    async def delete_account(self, account_id: str) -> None:
        await self._request("DELETE", self._acc(account_id))

    async def connect(self, account_id: str, method: str | None = None, phone: str | None = None) -> dict:
        body: dict[str, Any] = {}
        if method:
            body["method"] = method
        if phone:
            body["phone"] = phone
        return await self._request("POST", f"{self._acc(account_id)}/connect", json=body, timeout=60.0)

    async def qr(self, account_id: str) -> dict[str, Any]:
        return await self._request("GET", f"{self._acc(account_id)}/qr")

    async def pair(self, account_id: str, phone: str) -> dict[str, Any]:
        return await self._request(
            "POST", f"{self._acc(account_id)}/pair", json={"phone": phone}, timeout=60.0
        )

    async def logout(self, account_id: str) -> dict[str, Any]:
        return await self._request("POST", f"{self._acc(account_id)}/logout", json={})

    async def disconnect(self, account_id: str) -> dict[str, Any]:
        return await self._request("POST", f"{self._acc(account_id)}/disconnect", json={})

    async def status(self, account_id: str, timeout: float | None = None) -> dict[str, Any]:
        return await self._request("GET", f"{self._acc(account_id)}/status", timeout=timeout)

    # -- WhatsApp operations --------------------------------------------------------------------------------
    async def check(self, account_id: str, phones: list[str]) -> list[dict[str, Any]]:
        return await self._request("POST", f"{self._acc(account_id)}/check", json={"phones": phones}) or []

    async def profile(self, account_id: str, jid: str) -> dict[str, Any]:
        return await self._request(
            "GET", f"{self._acc(account_id)}/profile/{quote(jid, safe='')}", timeout=30.0
        )

    async def presence(self, account_id: str, jid: str, state: str) -> None:
        await self._request("POST", f"{self._acc(account_id)}/presence", json={"jid": jid, "state": state})

    async def send(
        self,
        account_id: str,
        jid: str,
        *,
        text: str | None = None,
        media: dict[str, Any] | None = None,
        quoted: dict[str, Any] | None = None,
        typing_ms: int | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"jid": jid}
        if text is not None:
            body["text"] = text
        if media:
            body["media"] = media
        if quoted:
            body["quoted"] = quoted
        if typing_ms:
            body["typing_ms"] = int(typing_ms)
        timeout = self.media_timeout if media else self.timeout
        return await self._request(
            "POST", f"{self._acc(account_id)}/send", json=body, timeout=timeout, sending=True
        )

    async def read(self, account_id: str, jid: str, wa_message_ids: list[str]) -> None:
        await self._request(
            "POST", f"{self._acc(account_id)}/read", json={"jid": jid, "wa_message_ids": wa_message_ids}
        )

    async def fake_inbound(self, account_id: str, jid: str, text: str, push_name: str | None = None) -> dict:
        """Fake mode only (``FAKE_WA=1``): simulate an inbound message."""

        body: dict[str, Any] = {"jid": jid, "text": text}
        if push_name:
            body["push_name"] = push_name
        return await self._request("POST", f"{self._acc(account_id)}/fake/inbound", json=body)


# --------------------------------------------------------------------------------------------------------
# Process-wide access (one client per event loop)
# --------------------------------------------------------------------------------------------------------
_config: dict[str, str] = {}
_clients: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, GatewayClient] = weakref.WeakKeyDictionary()
_override: Any = None
_tasks: set[asyncio.Task[Any]] = set()


def configure(base_url: str, token: str) -> None:
    _config["base_url"] = base_url
    _config["token"] = token


def set_client(client: Any) -> None:
    """Install a client (tests, a fake); ``None`` restores the real per-loop client."""

    global _override
    _override = client


# The gateway URL of the test settings: ``app.core.netguard`` refuses it (and the live ports) at
# once under ``Settings.testing``, so a test never reaches a gateway that happens to run on this PC.
OFFLINE_URL = netguard.OFFLINE_URL


def get_client() -> GatewayClient:
    if _override is not None:
        return _override
    base_url = _config.get("base_url") or get_settings().gateway_url
    loop = asyncio.get_running_loop()
    client = _clients.get(loop)
    if client is None or client.base_url != base_url.rstrip("/"):
        token = _config.get("token") or load_secrets(get_settings()).gateway_token
        client = GatewayClient(base_url, token)
        _clients[loop] = client
    return client


async def close_client() -> None:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    client = _clients.pop(loop, None)
    if client is not None:
        with contextlib.suppress(Exception):
            await client.aclose()


# --------------------------------------------------------------------------------------------------------
# Health
# --------------------------------------------------------------------------------------------------------
def _accounts_snapshot() -> list[dict[str, Any]]:
    from app.campaigns.policy import account_cap_today, load_policy, sends_today
    from app.db.session import read_session
    from app.models.whatsapp import WaAccount

    with read_session() as session:
        policy = load_policy(session)
        rows = list(session.scalars(select(WaAccount).order_by(WaAccount.created_at)))
        return [
            {
                # no phone number here: /health needs no session; /api/wa/accounts has it
                "id": a.id,
                "label": a.label,
                "status": a.status,
                "is_default": a.is_default,
                "daily_cap": account_cap_today(policy, a),
                "sends_today": sends_today(session, a.id),
            }
            for a in rows
        ]


OUTBOX_BACKLOG = 100  # waiting webhooks that make the gateway "degraded" on their own
OUTBOX_GROWTH_CHECKS = 3  # consecutive probes with a growing outbox while deliveries fail
_outbox_trend: dict[str, Any] = {"pending": None, "growing": 0}


def _outbox_problem(outbox: Any) -> str | None:
    """``outbox_backlog`` / ``webhook_failing`` / ``outbox_growing`` or None (events reach the API)."""

    if not isinstance(outbox, dict):
        return None
    pending = int(outbox.get("pending") or 0)
    failing = list(outbox.get("failing_accounts") or [])
    previous = _outbox_trend["pending"]
    growing = previous is not None and pending > previous
    _outbox_trend["growing"] = _outbox_trend["growing"] + 1 if growing else 0
    _outbox_trend["pending"] = pending
    if pending >= OUTBOX_BACKLOG:
        return "outbox_backlog"
    if failing and _outbox_trend["growing"] >= OUTBOX_GROWTH_CHECKS:
        return "outbox_growing"
    if failing and pending:
        return "webhook_failing"
    return None


PROBLEMS_AR = {
    "token_mismatch": (
        "رمز البوابة لا يطابق data\\secrets.json؛ أعد تشغيل البوابة (أو النظام) لتقرأ الرمز الحالي"
    ),
    "outbox_backlog": "أحداث واتساب متراكمة في البوابة ولم تصل إلى النظام",
    "outbox_growing": "أحداث واتساب تتراكم في البوابة ولا تصل إلى النظام",
    "webhook_failing": "البوابة تعيد محاولة إرسال أحداث واتساب إلى النظام",
}


async def _auth_probe() -> str | None:
    """An authenticated cheap call: ``token_mismatch`` when the gateway refuses our token (401)."""

    client = get_client()
    probe = getattr(client, "list_accounts", None)
    if probe is None:
        return None
    try:
        await probe(timeout=HEALTH_TIMEOUT)
    except GatewayError as exc:
        if exc.code == "gateway_unauthorized" or exc.gateway_code == "unauthorized":
            return "token_mismatch"
    return None


async def gateway_health() -> dict[str, Any]:
    """``{status, reachable, fake, outbox, accounts: [{id, label, status, state, daily_cap, ...}], reason?,
    message_ar?}``.

    ``status``: ``ok``, ``unreachable``, ``error`` (``reason: token_mismatch``: the gateway rejects our token,
    so sends fail and inbound events never arrive) or ``degraded`` (the webhook outbox is failing or growing).
    Account ``status`` is the CRM's stored status; ``state`` the gateway's live view (``disconnected`` when
    the gateway is unreachable). The DB snapshot and both probes run concurrently within ~0.9 s.
    """

    snapshot, probe, auth = await asyncio.gather(
        asyncio.to_thread(_accounts_snapshot),
        asyncio.wait_for(get_client().health(timeout=HEALTH_TIMEOUT), HEALTH_TIMEOUT),
        asyncio.wait_for(_auth_probe(), HEALTH_TIMEOUT),
        return_exceptions=True,
    )
    accounts: list[dict[str, Any]] = snapshot if isinstance(snapshot, list) else []
    live: dict[str, Any] | None = probe if isinstance(probe, dict) else None  # unreachable is a status
    live_accounts = (live or {}).get("accounts") or []
    live_status = {a.get("id"): a.get("status") for a in live_accounts if isinstance(a, dict)}
    for a in accounts:
        a["state"] = live_status.get(a["id"], "disconnected") if live is not None else "disconnected"
    out: dict[str, Any] = {
        "status": "ok" if live is not None else "unreachable",
        "reachable": live is not None,
        "fake": bool((live or {}).get("fake")),
        "outbox": (live or {}).get("outbox"),
        "accounts": accounts,
    }
    if live is not None:
        problem = auth if auth == "token_mismatch" else None
        if problem:
            out["status"] = "error"
        else:
            problem = _outbox_problem(out["outbox"])
            if problem:
                out["status"] = "degraded"
        if problem:
            out["reason"] = problem
            out["message_ar"] = PROBLEMS_AR[problem]
    return out


health.register("gateway", gateway_health)


# --------------------------------------------------------------------------------------------------------
# Lifecycle
# --------------------------------------------------------------------------------------------------------
def _testing(app: Any = None) -> bool:
    settings = getattr(getattr(app, "state", None), "settings", None) or get_settings()
    return bool(getattr(settings, "testing", False))


async def _flush_outbox_soon(app: Any = None, *, force: bool = False) -> None:
    """Ask the gateway to retry its queued events now (startup). A no-op under the test settings."""

    if _testing(app) and not force:
        return
    try:
        result = await get_client().flush_outbox()
        log.info("gateway outbox flush requested: %s", result)
    except Exception as exc:  # noqa: BLE001 - the gateway may simply not be running yet
        log.info("gateway outbox flush skipped: %s", getattr(exc, "code", type(exc).__name__))


SEEN_EVENTS_FILE = "wa_seen_events.json"
SEEN_FLUSH_SECONDS = 5.0
_seen_path: dict[str, Path] = {}


async def _flush_seen_loop(path: Path) -> None:
    from app.wa.state import seen_events

    while True:
        await asyncio.sleep(SEEN_FLUSH_SECONDS)
        if seen_events.dirty:
            try:
                await asyncio.to_thread(seen_events.dump, path)
            except OSError as exc:
                log.warning("could not write %s: %s", path, exc)


async def _warn_new_secrets(app: Any, *, force: bool = False) -> None:
    """The API just created ``data\\secrets.json``: a gateway that is already running still has the old token
    and webhook secret, so every call and every inbound event would be refused. A no-op under
    the test settings (: a test API must never notify about a gateway running on this PC)."""

    if _testing(app) and not force:
        return
    client = get_client()
    if not isinstance(client, GatewayClient):
        return  # an in-process fake (tests) shares the secrets by construction
    try:
        await asyncio.wait_for(client.health(timeout=HEALTH_TIMEOUT), HEALTH_TIMEOUT + 0.5)
    except Exception:  # noqa: BLE001 - no gateway running: it will read the new file when it starts
        return
    log.warning(
        "data/secrets.json was created by the API while a gateway is already running: restart the gateway "
        "so it uses the new gateway_token and webhook_secret"
    )
    from app.db.session import write_session
    from app.services.notifications import notify

    def write() -> None:
        with write_session() as s:
            notify(
                s,
                None,
                "wa.gateway_secrets",
                "أُنشئ ملف الأسرار من جديد والبوابة تعمل",
                "أعد تشغيل بوابة واتساب (أو النظام من START_CRM.bat) لتستخدم الرمز الجديد؛ "
                "وإلا ستُرفض الرسائل والأحداث الواردة.",
                "/settings/whatsapp",
            )

    with contextlib.suppress(Exception):
        await asyncio.to_thread(write)


def _spawn(coro: Any) -> None:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


@plugins.on_startup
async def start_gateway_client(app: Any) -> None:
    from app.wa.state import seen_events

    configure(app.state.settings.gateway_url, app.state.secrets.gateway_token)
    _spawn(_flush_outbox_soon(app))
    path = Path(app.state.settings.data_dir) / SEEN_EVENTS_FILE
    _seen_path["path"] = path
    loaded = await asyncio.to_thread(seen_events.load, path)
    if loaded:
        log.info("webhook replay protection: %d recent event ids loaded", loaded)
    _spawn(_flush_seen_loop(path))
    if getattr(app.state, "secrets_created", False):
        _spawn(_warn_new_secrets(app))


@plugins.on_shutdown
async def stop_gateway_client() -> None:
    from app.wa.state import seen_events

    for task in list(_tasks):
        task.cancel()
        with contextlib.suppress(BaseException):
            await task
    path = _seen_path.pop("path", None)
    if path is not None and seen_events.dirty:
        with contextlib.suppress(OSError):
            seen_events.dump(path)
    await close_client()
