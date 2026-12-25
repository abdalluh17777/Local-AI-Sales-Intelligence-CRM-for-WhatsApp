"""Opt-out conjugations, webhook URL policy, last-contact keys, e-mail
header
line breaks, test isolation from a live gateway, webhook test bookkeeping and the planner
starting at the window start (owner question 7)."""

from __future__ import annotations

import asyncio
import ipaddress
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.campaigns import scheduler
from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.db import session as db_session
from app.db.session import SessionLocal, write_session
from app.email import service as email_service
from app.integrations import webhooks
from app.models import Notification, OutboundWebhook, Setting
from app.schemas.crm import CompanyOut
from app.schemas.settings import DEFAULT_OPT_OUT_KEYWORDS, DEFAULT_OPT_OUT_PHRASES, OPT_OUT_PHRASES_R2
from app.services import settings as settings_service
from app.wa import gateway as wa_gateway
from app.wa.gateway import GatewayUnavailable
from app.wa.service import match_opt_out
from tests.conftest import err, make_settings
from tests.test_migrations import _downgrade, _upgrade

# ---- the opt-out corpus (tests/fixtures/optout_corpus.tsv) -----------------------------------
CORPUS_FILE = Path(__file__).parent / "fixtures" / "optout_corpus.tsv"


def load_corpus() -> list[tuple[str, str, str]]:
    rows = []
    for line in CORPUS_FILE.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        expected, text_, *note = line.split("\t")
        rows.append((expected, text_, note[0] if note else ""))
    return rows


CORPUS = load_corpus()


def _kind(text_: str) -> str:
    m = match_opt_out(text_, DEFAULT_OPT_OUT_KEYWORDS, DEFAULT_OPT_OUT_PHRASES)
    return "none" if m is None else ("certain" if m.certain else "suspected")


def test_the_corpus_is_large_and_well_formed() -> None:
    assert len(CORPUS) >= 60
    assert {e for e, _, _ in CORPUS} == {"certain", "suspected", "none"}
    probe = [r for r in CORPUS if r[2].startswith("review probe")]
    assert len(probe) == 36  # the review probe is kept whole
    assert sum("early false negative" in r[2] for r in probe) == 5


@pytest.mark.parametrize(("expected", "message", "note"), CORPUS)
def test_opt_out_corpus(expected: str, message: str, note: str) -> None:
    assert _kind(message) == expected, note


def test_the_corpus_has_no_false_positive() -> None:
    false_positives = [m for want, m, _ in CORPUS if want != "certain" and _kind(m) == "certain"]
    assert false_positives == []
    assert match_opt_out("لا تتصلوا بي مرة ثانية", DEFAULT_OPT_OUT_KEYWORDS, []).rule == "negation"


def test_new_default_phrases_reach_an_installed_database(client: TestClient) -> None:
    old = [p for p in DEFAULT_OPT_OUT_PHRASES if p not in OPT_OUT_PHRASES_R2 and p != "إزالة رقمي"]
    with write_session() as s:
        s.scalar(select(Setting).where(Setting.key == "opt_out_phrases")).value_json = [*old, "خاص بنا"]
        marker = s.scalar(select(Setting).where(Setting.key == settings_service.UPGRADES_KEY))
        if marker is not None:
            s.delete(marker)
    with write_session() as s:
        assert settings_service.upgrade_defaults(s) == ["fix1", "fix2"]
    with SessionLocal() as s:
        phrases = s.scalar(select(Setting).where(Setting.key == "opt_out_phrases")).value_json
    assert "خاص بنا" in phrases and "لا تراسلوني" in phrases and "إزالة رقمي" in phrases
    # once applied, a phrase the admin removes is not added back
    with write_session() as s:
        row = s.scalar(select(Setting).where(Setting.key == "opt_out_phrases"))
        row.value_json = [p for p in row.value_json if p != "توقفوا"]
    with write_session() as s:
        assert settings_service.upgrade_defaults(s) == []
    with SessionLocal() as s:
        assert "توقفوا" not in s.scalar(select(Setting).where(Setting.key == "opt_out_phrases")).value_json
    bootstrap = client.post(
        "/api/auth/bootstrap", json={"name": "م", "email": "a@b.example", "password": "SalesAI#2026"}
    )
    assert bootstrap.status_code == 201
    assert settings_service.UPGRADES_KEY not in client.get("/api/settings").json()


# ---- webhook URL policy ------------------------------------------------------------------------------
def _hook(admin: TestClient, url: str, **extra: Any) -> Any:
    return admin.post("/api/webhooks", json={"url": url, "events": ["*"], **extra})


def test_webhook_url_policy(admin: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(webhooks, "AUTO_DELIVER", False)
    r = _hook(admin, "http://user:pw@127.0.0.1:8899/creds")
    assert r.status_code == 422 and err(r) == "url_credentials"
    for url in ("http://169.254.169.254/latest/meta-data", "http://[fd00:ec2::254]/x", "http://[fe80::1]/x"):
        r = _hook(admin, url)
        assert r.status_code == 422 and err(r) == "url_not_allowed", url
    r = _hook(admin, "http://0.0.0.0:8820/x")
    assert r.status_code == 422 and err(r) == "invalid_url"
    allowed = _hook(admin, "http://169.254.169.254/latest", allow_private=True)
    assert allowed.status_code == 201 and allowed.json()["is_local"] and allowed.json()["allow_private"]
    for url in (
        "http://127.0.0.1:5678/webhook/crm",
        "http://localhost:5678/x",
        "http://[::1]:5678/x",
        "http://192.168.1.20/x",
        "http://n8n:5678/x",
    ):
        r = _hook(admin, url)
        assert r.status_code == 201 and r.json()["is_local"] is True, url
    public = _hook(admin, "https://hooks.example.com/in").json()
    assert public["is_local"] is False and public["allow_private"] is False
    r = admin.patch(f"/api/webhooks/{public['id']}", json={"url": "http://169.254.169.254/x"})
    assert r.status_code == 422 and err(r) == "url_not_allowed"
    r = admin.patch(f"/api/webhooks/{public['id']}", json={"url": "http://127.0.0.1:5678/x"})
    assert r.status_code == 200 and r.json()["is_local"] is True
    listed = {w["id"]: w for w in admin.get("/api/webhooks").json()}
    assert listed[public["id"]]["is_local"] is True


def test_address_classes() -> None:
    cls = webhooks.address_class
    assert cls(ipaddress.ip_address("169.254.169.254")) == "metadata"
    assert cls(ipaddress.ip_address("::ffff:169.254.169.254")) == "metadata"
    assert (
        cls(ipaddress.ip_address("10.0.0.5")) == "local" and cls(ipaddress.ip_address("127.0.0.1")) == "local"
    )
    assert (
        cls(ipaddress.ip_address("8.8.8.8")) == "public" and cls(ipaddress.ip_address("0.0.0.0")) == "invalid"
    )


def test_a_name_resolving_to_a_metadata_address_is_not_called(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_getaddrinfo(self: Any, host: str, port: Any, *args: Any, **kwargs: Any) -> list[Any]:
        return [(2, 1, 6, "", ("169.254.169.254", 0))]

    monkeypatch.setattr(asyncio.BaseEventLoop, "getaddrinfo", fake_getaddrinfo)
    hook = OutboundWebhook(url="https://evil.example.com/x", secret="s" * 20, allow_private=False)
    assert asyncio.run(webhooks.blocked_at_delivery(hook)).startswith("blocked_address")
    hook.allow_private = True
    assert asyncio.run(webhooks.blocked_at_delivery(hook)) is None


# ---- a failed «اختبار» counts as a failure -----------------------------------------------------------
def test_a_failed_test_call_increments_failures(admin: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    status = {"code": 500}
    monkeypatch.setattr(
        webhooks, "_transport", httpx.MockTransport(lambda req: httpx.Response(status["code"], json={}))
    )
    monkeypatch.setattr(webhooks, "AUTO_DELIVER", False)
    hook = _hook(admin, "https://hooks.example.com/in").json()
    out = admin.post(f"/api/webhooks/{hook['id']}/test").json()
    assert out["delivered"] is False and out["response_code"] == 500
    row = admin.get(f"/api/webhooks/{hook['id']}").json()
    assert row["failures"] == 1 and row["failed"] == 1 and row["last_status"] == "500"
    admin.post(f"/api/webhooks/{hook['id']}/test")
    assert admin.get(f"/api/webhooks/{hook['id']}").json()["failures"] == 2
    status["code"] = 200
    assert admin.post(f"/api/webhooks/{hook['id']}/test").json()["delivered"] is True
    assert admin.get(f"/api/webhooks/{hook['id']}").json()["failures"] == 0


# ---- last contact lives under «_» keys ---------------------------------------------------------------
def test_last_contact_is_operational_state_not_research(admin: TestClient) -> None:
    company = admin.post("/api/companies", json={"name": "شركة الاتصال", "research_json": {"المدينة": "جدة"}})
    cid = company.json()["id"]
    r = admin.post("/api/activities", json={"kind": "call", "company_id": cid, "summary": "مكالمة تعريفية"})
    assert r.status_code == 201, r.text
    detail = admin.get(f"/api/companies/{cid}").json()
    research = detail["research_json"]
    assert "last_contact_at" not in research and "last_contact_kind" not in research
    assert research["_last_contact_kind"] == "call" and research["المدينة"] == "جدة"
    assert detail["last_contact_at"] and detail["last_contact_kind"] == "call"
    listed = admin.get("/api/companies", params={"q": "شركة الاتصال"}).json()["items"][0]
    assert listed["last_contact_at"] == detail["last_contact_at"]
    # rows written before migration 0003 are still read
    old = CompanyOut.model_validate(
        {
            **{k: detail[k] for k in CompanyOut.model_fields if k in detail and k != "last_contact_at"},
            "last_contact_kind": None,
            "research_json": {"last_contact_at": "2026-10-01T09:00:00+00:00", "last_contact_kind": "email"},
        }
    )
    assert old.last_contact_at == datetime(2026, 10, 1, 9, 0, tzinfo=UTC) and old.last_contact_kind == "email"
    headers = admin.get("/api/exports/companies.csv", params={"research": 1}).content.decode("utf-8-sig")
    assert "_last_contact_at" not in headers.splitlines()[0] and "المدينة" in headers.splitlines()[0]


def test_migration_0003_moves_the_last_contact_keys(tmp_path: Path) -> None:
    settings = make_settings(tmp_path)
    settings.ensure_dirs()
    engine = db_session.make_engine(settings)
    research = {"المدينة": "جدة", "last_contact_at": "2026-10-01T09:00:00+00:00", "last_contact_kind": "call"}
    try:
        _upgrade(settings, "0002", engine)
        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO companies (id, name, name_normalized, lifecycle_stage, is_archived, "
                    "research_json, created_at, updated_at) VALUES ('C1', 'ش', 'ش', 'lead', 0, :r, "
                    "'2026-10-01 10:00:00', '2026-10-01 10:00:00')"
                ),
                {"r": json.dumps(research, ensure_ascii=False)},
            )
            conn.execute(
                text(
                    "INSERT INTO outbound_webhooks (id, url, secret, is_active, failures, created_at, "
                    "updated_at)"
                    " VALUES ('W1', 'http://127.0.0.1:5678/x', 'sssssssssssssssss', 1, 0, "
                    "'2026-10-01 10:00:00', '2026-10-01 10:00:00')"
                )
            )
        _upgrade(settings, "head", engine)
        with engine.connect() as conn:
            moved = json.loads(conn.execute(text("SELECT research_json FROM companies")).scalar())
            assert moved == {
                "المدينة": "جدة",
                "_last_contact_at": "2026-10-01T09:00:00+00:00",
                "_last_contact_kind": "call",
            }
            assert conn.execute(text("SELECT is_local, allow_private FROM outbound_webhooks")).one() == (1, 0)
        _downgrade(settings, "0002", engine)
        with engine.connect() as conn:
            back = json.loads(conn.execute(text("SELECT research_json FROM companies")).scalar())
            assert back == research
            cols = {r[1] for r in conn.execute(text("PRAGMA table_info(outbound_webhooks)"))}
            assert "is_local" not in cols
        _upgrade(settings, "head", engine)
    finally:
        engine.dispose()


# ---- line breaks in e-mail headers -------------------------------------------------------------------
SMTP = {"host": "smtp.example.com", "from_email": "sales@memar.example", "from_name": "فريق\r\nمعمار"}


def test_header_line_breaks_never_crash_the_send(monkeypatch: pytest.MonkeyPatch) -> None:
    msg = email_service.build_message(
        SMTP,
        "sami@baha.example",
        "Hello\r\nBcc: evil@x.com",
        "نص",
        [{"mime": "text/plain\r\nX: y", "file_name": "a\nb.txt", "content": b"x"}],
        to_name="سامي\nالعتيبي",
    )
    assert msg["Subject"] == "Hello Bcc: evil@x.com" and msg["Bcc"] is None
    assert "\n" not in str(msg["To"]) and "\n" not in str(msg["From"])

    def refuse(*args: Any, **kwargs: Any) -> str:
        raise ValueError("Header values may not contain linefeed or carriage return characters")

    monkeypatch.setattr(email_service, "make_msgid", refuse)  # whatever the library still refuses: 422
    with pytest.raises(AppError) as exc:
        email_service.build_message(SMTP, "sami@baha.example", "s", "b")
    assert exc.value.status == 422 and exc.value.code == "invalid_header"


def test_send_strips_line_breaks_in_validators(admin: TestClient) -> None:
    r = admin.post(
        "/api/email/send", json={"to_email": "sami@baha.example", "subject": "\r\n", "body_text": "نص"}
    )
    assert r.status_code == 422  # an empty subject once the line break is gone
    from app.email.api import EmailSendIn

    body = EmailSendIn(to_email="sami@baha.example\r\n", subject="Hello\r\nBcc: evil@x.com", body_text="x")
    assert body.subject == "Hello Bcc: evil@x.com" and body.to_email == "sami@baha.example"


# ---- a test API never reaches a gateway running on this PC -------------------------------------------
def test_test_settings_never_reach_a_real_gateway(admin: TestClient) -> None:
    settings = get_settings()
    assert settings.testing is True and settings.gateway_url == wa_gateway.OFFLINE_URL
    assert Settings().gateway_url == wa_gateway.OFFLINE_URL  # the process-wide fallback too

    async def probe() -> float:
        client = wa_gateway.get_client()
        start = asyncio.get_running_loop().time()
        with pytest.raises(GatewayUnavailable):
            await client.health(timeout=5)
        return asyncio.get_running_loop().time() - start

    assert asyncio.run(probe()) < 0.5  # refused in-process, no 2-second connect timeout
    calls: list[str] = []

    class Recorder:
        async def flush_outbox(self) -> None:
            calls.append("flush")

        async def health(self, timeout: float = 1.0) -> dict[str, Any]:
            calls.append("health")
            return {"ok": True}

    wa_gateway.set_client(Recorder())
    try:
        asyncio.run(wa_gateway._flush_outbox_soon(admin.app))
        asyncio.run(wa_gateway._warn_new_secrets(admin.app))
    finally:
        wa_gateway.set_client(None)
    assert calls == []
    with SessionLocal() as s:
        assert s.scalar(select(Notification).where(Notification.kind == "wa.gateway_secrets")) is None


@pytest.mark.parametrize("port", [8820, 8821, 11434, 9])
def test_every_http_client_refuses_the_live_services_under_test_settings(port: int) -> None:
    """The guard is central (app.core.netguard): the gateway client, the model client and webhook deliveries
    all get a transport that refuses a loopback live port at once, whatever URL a test passes."""

    from app.ai.llm import LLM, ModelError
    from app.core import netguard

    url = f"http://127.0.0.1:{port}"
    assert netguard.is_blocked(url) and netguard.is_blocked(f"http://localhost:{port}/x")
    assert not netguard.is_blocked("http://127.0.0.1:18821") and not netguard.is_blocked(
        "https://example.com"
    )

    async def run() -> float:
        loop = asyncio.get_running_loop()
        start = loop.time()
        with pytest.raises(GatewayUnavailable):
            await wa_gateway.GatewayClient(url, "T").health(timeout=5)
        with pytest.raises(ModelError):
            await LLM(url, "crm-assistant").json_chat([{"role": "user", "content": "x"}], {"type": "object"})
        hook = OutboundWebhook(url=url + "/hook", secret="s" * 20, allow_private=True)
        code, error = await webhooks.post(hook, "D1", "webhook.test", {"x": 1})
        assert code is None and error and "blocked under the test settings" in error
        return loop.time() - start

    assert asyncio.run(run()) < 1.0  # refused in-process: no connection attempt, no 2-second timeout


# ---- planner: the first send at the window start -----------------------------------------------------------
BH = {"days": [0, 1, 2, 3, 4, 5, 6], "start": "00:00", "end": "23:59", "timezone": "Asia/Riyadh"}


def _account() -> scheduler.AccountInfo:
    return scheduler.AccountInfo("A", cap_for_day=lambda d: 1000)


@pytest.mark.parametrize("seed", ["s1", "s2", "s3", "s4"])
def test_the_first_send_is_at_the_window_start(seed: str) -> None:
    start = datetime(2026, 10, 5, 7, 0, tzinfo=UTC)  # 10:00 Riyadh
    slots = scheduler.plan(1, [_account()], start, start + timedelta(hours=2), BH, 90, 30, seed)
    assert len(slots) == 1 and start <= slots[0][1] < start + timedelta(seconds=90)
    many = scheduler.plan(10, [_account()], start, start + timedelta(hours=2), BH, 90, 30, seed)
    times = [t for _, t in many]
    assert start <= times[0] < start + timedelta(seconds=90)
    assert all(b - a >= timedelta(seconds=90) for a, b in zip(times, times[1:], strict=False))
    assert times[-1] >= start + timedelta(minutes=90)  # spread across the window, not packed at its start
    assert times[-1] < start + timedelta(hours=2)
