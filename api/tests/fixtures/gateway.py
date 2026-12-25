"""Run the real WhatsApp gateway (``gateway/dist/server.js``, ``FAKE_WA=1 FAKE_FAST=1``) next to a real API
server (uvicorn in a thread) for integration tests.

``running_stack()`` picks two free ports, creates a data folder under ``api/.tmp-tests/``, starts the API with
that data folder (its ``secrets.json`` provides the token/secret handed to the gateway through
``GATEWAY_TOKEN``/``WEBHOOK_SECRET``), starts the gateway with its data/auth folders in the same place and
``API_WEBHOOK_URL`` pointing at the API, waits for both ``/health`` endpoints and tears everything down
afterwards (gateway process killed, uvicorn stopped, folder removed). ``gateway_available()`` tells tests to
skip when Node or the gateway build is missing (it runs ``npm run build`` once when only ``dist`` is missing).
"""

from __future__ import annotations

import contextlib
import logging
import os
import shutil
import socket
import subprocess
import threading
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from app.core.config import API_DIR, Settings, set_settings

ROOT = API_DIR.parent


def _tool(name: str, windows_name: str) -> Path:
    """The project's own Node (``tools/node``), else the one on PATH (CI, a plain checkout)."""
    local = ROOT / "tools" / "node" / windows_name
    return local if local.exists() else Path(shutil.which(name) or local)


NODE = _tool("node", "node.exe")
NPM = _tool("npm", "npm.cmd")
GATEWAY_DIR = ROOT / "gateway"
SERVER_JS = GATEWAY_DIR / "dist" / "server.js"
TMP_ROOT = API_DIR / ".tmp-tests"

_build_result: tuple[bool, str] | None = None


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def gateway_available() -> tuple[bool, str]:
    """``(True, "")`` when node and ``gateway/dist/server.js`` exist (building it once if needed)."""

    global _build_result
    if _build_result is not None:
        return _build_result
    if not NODE.exists():
        _build_result = (False, "Node.js not found (scripts/setup.ps1 installs it)")
        return _build_result
    if not (GATEWAY_DIR / "node_modules").exists():
        _build_result = (False, "gateway/node_modules missing (run npm install in gateway)")
        return _build_result
    if not SERVER_JS.exists() and NPM.exists():
        env = {**os.environ, "PATH": f"{NODE.parent}{os.pathsep}{os.environ.get('PATH', '')}"}
        subprocess.run(  # noqa: S603 - fixed local command
            [str(NPM), "run", "build"],
            cwd=GATEWAY_DIR,
            env=env,
            timeout=600,
            capture_output=True,
            check=False,
        )
    _build_result = (SERVER_JS.exists(), "" if SERVER_JS.exists() else "gateway/dist/server.js missing")
    return _build_result


def _wait_http(url: str, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with contextlib.suppress(httpx.HTTPError):
            if httpx.get(url, timeout=1.0).status_code < 500:
                return True
        time.sleep(0.1)
    return False


@dataclass
class Stack:
    api_url: str
    gateway_url: str
    tmp: Path
    token: str
    webhook_secret: str
    app: Any
    gateway_log: Path
    timings: dict[str, float] = field(default_factory=dict)

    def client(self) -> httpx.Client:
        return httpx.Client(base_url=self.api_url, timeout=60.0)

    def gateway(self) -> httpx.Client:
        return httpx.Client(base_url=self.gateway_url, timeout=30.0, headers={"X-Gateway-Token": self.token})


@contextlib.contextmanager
def running_stack(tick_seconds: float = 0.5) -> Iterator[Stack]:
    import uvicorn

    from app.campaigns import dispatcher
    from app.db import session as db_session
    from app.main import create_app
    from app.wa import gateway as wa_gateway

    started = time.monotonic()
    api_port, gw_port = free_port(), free_port()
    tmp = TMP_ROOT / f"gw-{uuid.uuid4().hex[:10]}"
    (tmp / "data").mkdir(parents=True, exist_ok=True)
    settings = Settings(
        root=tmp,
        data_dir=tmp / "data",
        web_dist=tmp / "web" / "dist",
        write_openapi=False,
        log_to_stdout=False,
        api_port=api_port,
        gateway_url=f"http://127.0.0.1:{gw_port}",
        ollama_url="http://127.0.0.1:9",  # never reach a real model from these tests
    )
    saved = (dispatcher.TICK_SECONDS, dispatcher.INITIAL_DELAY_SECONDS)
    dispatcher.TICK_SECONDS = tick_seconds
    dispatcher.INITIAL_DELAY_SECONDS = tick_seconds
    wa_gateway.set_client(None)
    app = create_app(settings)
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=api_port, log_level="warning", lifespan="on")
    )
    thread = threading.Thread(target=server.run, name="test-api", daemon=True)
    thread.start()
    proc: subprocess.Popen[bytes] | None = None
    log_file = tmp / "gateway.log"
    log_handle = log_file.open("wb")
    try:
        if not _wait_http(f"http://127.0.0.1:{api_port}/health", 60):
            raise RuntimeError("API did not start")
        api_ready = time.monotonic()
        env = {
            **os.environ,
            "FAKE_WA": "1",
            "FAKE_FAST": "1",
            "GATEWAY_PORT": str(gw_port),
            "API_WEBHOOK_URL": f"http://127.0.0.1:{api_port}/internal/wa/events",
            "GATEWAY_TOKEN": app.state.secrets.gateway_token,
            "WEBHOOK_SECRET": app.state.secrets.webhook_secret,
            "GATEWAY_DATA_DIR": str(tmp / "gateway-data"),
            "GATEWAY_AUTH_DIR": str(tmp / "gateway-auth"),
            "ATTACHMENTS_DIR": str(tmp / "data" / "attachments"),
            "SALESAI_ROOT": str(ROOT),
            "LOG_LEVEL": "warn",
            "WEBHOOK_BACKOFF_MS": "200,500,1000",
            "RECONNECT_BACKOFF_MS": "200,500,1000",
        }
        proc = subprocess.Popen(  # noqa: S603 - fixed local command
            [str(NODE), str(SERVER_JS)], cwd=GATEWAY_DIR, env=env, stdout=log_handle, stderr=subprocess.STDOUT
        )
        if not _wait_http(f"http://127.0.0.1:{gw_port}/health", 30):
            raise RuntimeError(f"gateway did not start: {log_file.read_text(errors='replace')[-2000:]}")
        gateway_ready = time.monotonic()
        stack = Stack(
            api_url=f"http://127.0.0.1:{api_port}",
            gateway_url=f"http://127.0.0.1:{gw_port}",
            tmp=tmp,
            token=app.state.secrets.gateway_token,
            webhook_secret=app.state.secrets.webhook_secret,
            app=app,
            gateway_log=log_file,
            timings={"api_start_s": api_ready - started, "gateway_start_s": gateway_ready - api_ready},
        )
        yield stack
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=10)
        log_handle.close()
        server.should_exit = True
        thread.join(timeout=20)
        dispatcher.TICK_SECONDS, dispatcher.INITIAL_DELAY_SECONDS = saved
        wa_gateway.set_client(None)
        db_session.dispose()
        set_settings(Settings())
        root_logger = logging.getLogger()
        for handler in list(root_logger.handlers):  # api.log inside tmp stays open otherwise (Windows)
            if str(getattr(handler, "baseFilename", "")).startswith(str(tmp)):
                root_logger.removeHandler(handler)
                handler.close()
        shutil.rmtree(tmp, ignore_errors=True)
        with contextlib.suppress(OSError):
            TMP_ROOT.rmdir()  # only when empty


# --------------------------------------------------------------------------------------------------------
# Unit-test helpers: an in-process fake of GatewayClient, signed webhook events, isolation fixtures
# --------------------------------------------------------------------------------------------------------
class FakeGatewayClient:
    """Duck-typed ``GatewayClient`` recording calls. ``send_errors`` (a list) are raised by the next sends."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.sent: list[dict[str, Any]] = []
        self.reads: list[dict[str, Any]] = []
        self.send_errors: list[Exception] = []
        self.status_by_account: dict[str, str] = {}
        self.business_names: dict[str, str] = {}
        self.unavailable = False
        self.token_ok = True  # False: authenticated routes answer like a gateway with another token (401)
        self.outbox: dict[str, Any] | None = None  # what /health reports as ``outbox``
        self.before_send: Any = None  # optional callable run inside send() before the message "goes out"
        self.slept: list[float] = []  # manual-send humanised gaps (``app.wa.sending._sleep`` is patched)
        self._locks: dict[str, Any] = {}
        self._n = 0

    def send_lock(self, account_id: str) -> Any:
        import asyncio

        if account_id not in self._locks:
            self._locks[account_id] = asyncio.Lock()
        return self._locks[account_id]

    def _call(self, name: str, *args: Any) -> None:
        from app.wa.gateway import GatewayUnavailable

        self.calls.append((name, args))
        if self.unavailable:
            raise GatewayUnavailable({"reason": "fake"})

    def called(self, name: str) -> list[tuple[Any, ...]]:
        return [args for n, args in self.calls if n == name]

    async def health(self, timeout: float = 1.0) -> dict[str, Any]:
        self._call("health")
        accounts = [{"id": k, "status": v} for k, v in self.status_by_account.items()]
        return {"ok": True, "fake": True, "accounts": accounts, "outbox": self.outbox}

    async def list_accounts(self, timeout: float | None = None) -> list[dict[str, Any]]:
        from app.wa.gateway import GatewayError

        self._call("list_accounts")
        if not self.token_ok:
            raise GatewayError(
                "gateway_unauthorized",
                "رمز بوابة واتساب غير صحيح",
                502,
                gateway_status=401,
                gateway_code="unauthorized",
            )
        return [{"id": k, "status": v} for k, v in self.status_by_account.items()]

    async def flush_outbox(self) -> dict[str, Any]:
        self._call("flush_outbox")
        return {"pending": 0}

    async def create_account(self, label: str, account_id: str) -> dict[str, Any]:
        self._call("create_account", label, account_id)
        self.status_by_account.setdefault(account_id, "disconnected")
        return {"id": account_id, "label": label, "phone": None, "status": "disconnected"}

    async def delete_account(self, account_id: str) -> None:
        self._call("delete_account", account_id)

    async def connect(self, account_id: str, method: str | None = None, phone: str | None = None) -> dict:
        self._call("connect", account_id, method, phone)
        self.status_by_account[account_id] = "qr"
        out: dict[str, Any] = {"status": "qr"}
        if method == "pairing" and phone:
            out["pairing_code"] = "FAKE-2026"
        return out

    async def qr(self, account_id: str) -> dict[str, Any]:
        self._call("qr", account_id)
        return {"qr": "data:image/png;base64,AAAA", "expires_at": None, "pairing_code": None}

    async def pair(self, account_id: str, phone: str) -> dict[str, Any]:
        self._call("pair", account_id, phone)
        return {"code": "FAKE-2026"}

    async def logout(self, account_id: str) -> dict[str, Any]:
        self._call("logout", account_id)
        self.status_by_account[account_id] = "disconnected"
        return {"status": "disconnected"}

    async def disconnect(self, account_id: str) -> dict[str, Any]:
        self._call("disconnect", account_id)
        self.status_by_account[account_id] = "disconnected"
        return {"status": "disconnected"}

    async def status(self, account_id: str, timeout: float | None = None) -> dict[str, Any]:
        self._call("status", account_id)
        return {"status": self.status_by_account.get(account_id, "disconnected"), "phone": "+966500000000"}

    async def check(self, account_id: str, phones: list[str]) -> list[dict[str, Any]]:
        self._call("check", account_id, tuple(phones))
        out = []
        for p in phones:
            digits = "".join(ch for ch in p if ch.isdigit())
            exists = not digits.endswith("0")
            out.append({"phone": p, "exists": exists, "jid": f"{digits}@s.whatsapp.net" if exists else None})
        return out

    async def profile(self, account_id: str, jid: str) -> dict[str, Any]:
        self._call("profile", account_id, jid)
        return {"jid": jid, "business_name": self.business_names.get(jid)}

    async def presence(self, account_id: str, jid: str, state: str) -> None:
        self._call("presence", account_id, jid, state)

    async def send(self, account_id: str, jid: str, **kwargs: Any) -> dict[str, Any]:
        self._call("send", account_id, jid)
        if self.before_send is not None:
            hook, self.before_send = self.before_send, None
            result = hook(account_id, jid)
            if hasattr(result, "__await__"):
                await result
        if self.send_errors:
            raise self.send_errors.pop(0)
        self._n += 1
        wa_id = f"FAKE-OUT-{self._n}"
        self.sent.append({"account_id": account_id, "jid": jid, "wa_message_id": wa_id, **kwargs})
        return {"wa_message_id": wa_id, "timestamp": int(time.time())}

    async def read(self, account_id: str, jid: str, wa_message_ids: list[str]) -> None:
        self._call("read", account_id, jid)
        self.reads.append({"account_id": account_id, "jid": jid, "ids": list(wa_message_ids)})


def signed_event(
    secret: str,
    event_type: str,
    payload: dict[str, Any],
    account_id: str | None,
    *,
    event_id: str | None = None,
    timestamp: float | None = None,
    signature: str | None = None,
) -> tuple[bytes, dict[str, str]]:
    """Body and headers exactly as the gateway sends them (HMAC-SHA256 over ``<timestamp>.<raw body>``)."""

    import json

    from app.core.ids import new_id

    event_id = event_id or new_id()
    event = {
        "event_id": event_id,
        "type": event_type,
        "account_id": account_id,
        "at": "2026-10-03T10:00:00Z",
        "payload": {"account_id": account_id, **payload},
    }
    body = json.dumps(event, ensure_ascii=False).encode("utf-8")
    ts = str(int(timestamp if timestamp is not None else time.time()))
    headers = {
        "Content-Type": "application/json",
        "X-Gateway-Event-Id": event_id,
        "X-Gateway-Event-Type": event_type,
        "X-Gateway-Timestamp": ts,
        "X-Gateway-Signature": signature or sign(secret, body, ts),
    }
    return body, headers


def sign(secret: str, body: bytes, timestamp: str) -> str:
    """The webhook signature scheme (gateway ``webhook.ts`` and ``app.wa.routers.events``)."""

    import hashlib
    import hmac

    return "sha256=" + hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()


def post_event(
    client: Any, event_type: str, payload: dict[str, Any], account_id: str | None, **kw: Any
) -> Any:
    """POST a signed event to ``/internal/wa/events`` through a TestClient."""

    body, headers = signed_event(
        client.app.state.secrets.webhook_secret, event_type, payload, account_id, **kw
    )
    return client.post("/internal/wa/events", content=body, headers=headers)


def connected_account(label: str = "مبيعات", **fields: Any) -> str:
    """A ``wa_accounts`` row already connected (steady cap unless ``warmup_started_on`` is given)."""

    from app.db.session import write_session
    from app.models import WaAccount

    with write_session() as s:
        a = WaAccount(
            label=label,
            status=fields.pop("status", "connected"),
            phone_e164=fields.pop("phone_e164", "+966500000000"),
            is_default=fields.pop("is_default", True),
            **fields,
        )
        s.add(a)
        s.flush()
        return a.id


def person(
    client: Any,
    company_name: str,
    phone: str,
    *,
    full_name: str = "م. خالد العتيبي",
    verified: bool | None = True,
    dm: bool = True,
    with_jid: bool = True,
) -> dict[str, str]:
    """Company + contact + one channel through the API; ``verified`` sets ``wa_exists`` (and the JID)."""

    from app.db.session import write_session
    from app.models import ContactChannel

    company = client.post(
        "/api/companies", json={"name": company_name, "city": "الرياض", "audit_class": "A1"}
    )
    assert company.status_code == 201, company.text
    contact = client.post(
        "/api/contacts",
        json={
            "full_name": full_name,
            "role": "مدير المشاريع",
            "company_id": company.json()["id"],
            "is_decision_maker": dm,
            "channels": [{"value_raw": phone}],
        },
    )
    assert contact.status_code == 201, contact.text
    channel = contact.json()["channels"][0]
    jid = (channel["value_e164"] or "").lstrip("+") + "@s.whatsapp.net"
    if verified is not None:
        with write_session() as s:
            ch = s.get(ContactChannel, channel["id"])
            ch.wa_exists = verified
            ch.wa_jid = jid if (verified and with_jid) else None
    return {
        "company_id": company.json()["id"],
        "contact_id": contact.json()["id"],
        "channel_id": channel["id"],
        "phone": channel["value_e164"],
        "jid": jid,
    }


def next_business_day(hour: int = 10, minute: int = 0) -> Any:
    """UTC datetime of the next Sunday..Thursday (Riyadh) at least one day ahead, at ``hour:minute`` local."""

    from datetime import UTC, datetime, timedelta
    from zoneinfo import ZoneInfo

    tz = ZoneInfo("Asia/Riyadh")
    day = datetime.now(tz).date() + timedelta(days=1)
    while (day.weekday() + 1) % 7 not in (0, 1, 2, 3, 4):
        day += timedelta(days=1)
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=tz).astimezone(UTC)


try:  # pytest fixtures for the unit tests (imported by tests/)
    import pytest

    @pytest.fixture(name="settings")
    def wp4_settings(tmp_path: Path, template_db: Path) -> Settings:
        """Like conftest's ``settings`` but with an unreachable gateway and model (no real I/O)."""

        from tests.conftest import make_settings

        s = make_settings(tmp_path, gateway_url="http://127.0.0.1:9", ollama_url="http://127.0.0.1:9")
        s.ensure_dirs()
        shutil.copyfile(template_db, s.db_path)
        return s

    @pytest.fixture(autouse=True)
    def fake_gateway() -> Iterator[FakeGatewayClient]:
        """Installs a ``FakeGatewayClient``, clears AI hook registrations and in-memory state."""

        from app.wa import gateway as wa_gateway
        from app.wa import hooks, sending
        from app.wa.state import connecting, failures, in_flight, pending_statuses, seen_events

        saved = (list(hooks._inbound_hooks), hooks._hook_writer, hooks._proofreader)
        saved_sleep = sending._sleep
        hooks.clear()
        failures.clear()
        pending_statuses.clear()
        seen_events.clear()
        in_flight.clear()
        connecting.clear()
        fake = FakeGatewayClient()

        async def no_wait(seconds: float) -> None:  # the gap is recorded, not waited (test_fix1_*)
            fake.slept.append(seconds)

        sending._sleep = no_wait
        wa_gateway.set_client(fake)
        try:
            yield fake
        finally:
            wa_gateway.set_client(None)
            sending._sleep = saved_sleep
            hooks.clear()
            hooks._inbound_hooks.extend(saved[0])
            hooks._hook_writer, hooks._proofreader = saved[1], saved[2]
            failures.clear()
            pending_statuses.clear()
            seen_events.clear()
            in_flight.clear()
            connecting.clear()

except ImportError:  # pragma: no cover
    pass
