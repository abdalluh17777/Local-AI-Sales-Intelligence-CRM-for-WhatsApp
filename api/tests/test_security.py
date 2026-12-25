# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""The role matrix over every mutating route, the signed webhook timestamp and persisted replay ids, gateway
health that sees a token mismatch or a growing outbox, docs and health without a session, the per-account
login lockout, the pre-import backup outside the write lock and admin-only import updates, and backup
mirrors without the WhatsApp session keys."""

from __future__ import annotations

import asyncio
import re
import time
import zipfile
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import Settings
from app.core.security import LoginThrottle
from app.db.session import read_session, write_lock
from app.models import Message, Notification
from app.services import backups
from app.wa import gateway as wa_gateway
from app.wa.state import seen_events
from tests.conftest import ADMIN, err, login_client
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    post_event,
    sign,
    signed_event,
    wp4_settings,
)
from tests.helpers import upload_workbook, workbook_bytes
from tests.test_imports import HEADERS, rows

MUTATING = ("post", "put", "patch", "delete")
PUBLIC = {"POST /api/auth/bootstrap", "POST /api/auth/login", "POST /api/auth/logout"}

# ---- every mutating route has a role decision --------------------------------------------------------
# 403 = admin only (the operator is refused before anything else). Any other number is what an operator gets
# with a dummy id and an empty body: the route is open to operators (404/422 = it reached the handler).
# Conditional rules are tested below: import commits that update existing companies (admin), template
# deletion only when unused, campaign deletion only for draft/review/aborted/completed (any role).
ADMIN_ONLY = {
    "DELETE /api/blocklist/{entry_id}",
    "DELETE /api/companies/{company_id}",
    "DELETE /api/conversations/{conversation_id}",
    "DELETE /api/email/settings",
    "DELETE /api/tokens/{token_id}",
    "DELETE /api/webhooks/{webhook_id}",
    "PATCH /api/tokens/{token_id}",
    "PATCH /api/webhooks/{webhook_id}",
    "POST /api/email/test",
    "POST /api/tokens",
    "POST /api/webhooks",
    "POST /api/webhooks/{webhook_id}/test",
    "PUT /api/email/settings",
    "DELETE /api/custom-fields/{field_id}",
    "DELETE /api/memory/{doc_id}",
    "DELETE /api/pipelines/{pipeline_id}",
    "DELETE /api/pipelines/{pipeline_id}/stages/{stage_id}",
    "DELETE /api/wa/accounts/{account_id}",
    "PATCH /api/custom-fields/{field_id}",
    "PATCH /api/pipelines/{pipeline_id}",
    "PATCH /api/pipelines/{pipeline_id}/stages/{stage_id}",
    "PATCH /api/users/{user_id}",
    "PATCH /api/wa/accounts/{account_id}",
    "POST /api/backups",
    "POST /api/backups/{name}/restore",
    "POST /api/companies/merge",
    "POST /api/custom-fields",
    "POST /api/memory/reload",
    "POST /api/pipelines",
    "POST /api/pipelines/{pipeline_id}/stages",
    "POST /api/pipelines/{pipeline_id}/stages/reorder",
    "POST /api/users",
    "POST /api/wa/accounts",
    "POST /api/wa/accounts/{account_id}/disconnect",
    "POST /api/wa/accounts/{account_id}/logout",
    "PUT /api/settings/{key}",
}
OPERATOR = {
    "DELETE /api/attachments/{attachment_id}": 404,
    "DELETE /api/campaigns/{campaign_id}": 404,
    "DELETE /api/contacts/{contact_id}": 404,
    "DELETE /api/contacts/{contact_id}/channels/{channel_id}": 404,
    "DELETE /api/deals/{deal_id}": 404,
    "DELETE /api/notes/{note_id}": 404,
    "DELETE /api/sequences/{sequence_id}": 404,
    "DELETE /api/tags/{tag_id}": 404,
    "DELETE /api/tasks/{task_id}": 404,
    "DELETE /api/templates/{template_id}": 404,
    "DELETE /api/templates/{template_id}/variants/{variant_id}": 404,
    "DELETE /api/views/{view_id}": 404,
    "PATCH /api/campaigns/{campaign_id}": 404,
    "PATCH /api/campaigns/{campaign_id}/recipients/{recipient_id}": 422,
    "PATCH /api/companies/{company_id}": 404,
    "PATCH /api/contacts/{contact_id}": 404,
    "PATCH /api/contacts/{contact_id}/channels/{channel_id}": 404,
    "PATCH /api/deals/{deal_id}": 404,
    "PATCH /api/memory/{doc_id}": 404,
    "PATCH /api/notes/{note_id}": 404,
    "PATCH /api/quotes/{quote_id}": 404,
    "PATCH /api/sequences/{sequence_id}": 404,
    "PATCH /api/tags/{tag_id}": 404,
    "PATCH /api/tasks/{task_id}": 404,
    "PATCH /api/templates/{template_id}": 404,
    "PATCH /api/templates/{template_id}/variants/{variant_id}": 404,
    "PATCH /api/views/{view_id}": 404,
    "POST /api/activities": 422,
    "POST /api/ai/call-notes": 422,
    "POST /api/ai/extract-contacts": 422,
    "POST /api/ai/hook": 422,
    "POST /api/ai/objection": 422,
    "POST /api/ai/opening-drafts": 422,
    "POST /api/ai/proofread": 422,
    "POST /api/ai/shift-summary": 422,
    "POST /api/ai/suggestions/{suggestion_id}/accept": 404,
    "POST /api/ai/suggestions/{suggestion_id}/reject": 404,
    "POST /api/ai/template-variants": 422,
    "POST /api/ai/thread-summary": 422,
    "POST /api/ai/triage": 422,
    "POST /api/attachments": 422,
    "POST /api/blocklist": 422,
    "POST /api/campaigns": 422,
    "POST /api/campaigns/{campaign_id}/abort": 404,
    "POST /api/campaigns/{campaign_id}/approve-all-green": 404,
    "POST /api/campaigns/{campaign_id}/audience": 404,
    "POST /api/campaigns/{campaign_id}/launch": 404,
    "POST /api/campaigns/{campaign_id}/pause": 404,
    "POST /api/campaigns/{campaign_id}/plan": 404,
    "POST /api/campaigns/{campaign_id}/render": 404,
    "POST /api/campaigns/{campaign_id}/rerun-excluded": 404,
    "POST /api/campaigns/{campaign_id}/resume": 404,
    "POST /api/campaigns/{campaign_id}/send-next-now": 404,
    "POST /api/companies": 422,
    "POST /api/companies/brief": 200,
    "POST /api/companies/bulk": 422,
    "POST /api/companies/{company_id}/archive": 404,
    "POST /api/companies/{company_id}/intake/dismiss": 404,
    "POST /api/companies/{company_id}/intake/merge": 404,
    "POST /api/companies/{company_id}/memory": 422,
    "POST /api/companies/{company_id}/unarchive": 404,
    "POST /api/contacts": 422,
    "POST /api/contacts/{contact_id}/channels": 422,
    "POST /api/contacts/{contact_id}/channels/{channel_id}/verify": 404,
    "POST /api/contacts/{contact_id}/opt-out": 404,
    "POST /api/conversations/{conversation_id}/assign": 404,
    "POST /api/conversations/{conversation_id}/attach": 422,
    "POST /api/conversations/{conversation_id}/messages": 422,
    "POST /api/conversations/{conversation_id}/opt-out": 422,
    "POST /api/conversations/{conversation_id}/read": 404,
    "POST /api/conversations/{conversation_id}/release-hold": 404,
    "POST /api/conversations/{conversation_id}/state": 422,
    "POST /api/deals": 422,
    "POST /api/deals/{deal_id}/lost": 422,
    "POST /api/deals/{deal_id}/move": 422,
    "POST /api/deals/{deal_id}/won": 404,
    "POST /api/email/draft": 422,
    "POST /api/email/send": 422,
    "POST /api/intake/lead": 422,
    "POST /api/voice/memo": 422,
    "POST /api/voice/transcribe": 422,
    "POST /api/enrollments/{enrollment_id}/stop": 404,
    "POST /api/imports/upload": 422,
    "POST /api/imports/{import_id}/commit": 404,
    "POST /api/imports/{import_id}/preview": 404,
    "POST /api/memory": 422,
    "POST /api/memory/ask": 422,
    "POST /api/notes": 422,
    "POST /api/notifications/read-all": 200,
    "POST /api/notifications/{notification_id}/read": 404,
    "POST /api/quotes": 422,
    "POST /api/quotes/{quote_id}/pdf": 404,
    "POST /api/quotes/{quote_id}/status": 422,
    "POST /api/sequences": 422,
    "POST /api/sequences/{sequence_id}/enroll": 422,
    "POST /api/shifts/start": 201,
    "POST /api/shifts/{shift_id}/end": 404,
    "POST /api/tags": 422,
    "POST /api/tags/assign": 422,
    "POST /api/tags/unassign": 422,
    "POST /api/tasks": 422,
    "POST /api/tasks/{task_id}/assign": 422,
    "POST /api/tasks/{task_id}/complete": 404,
    "POST /api/tasks/{task_id}/reopen": 404,
    "POST /api/tasks/{task_id}/snooze": 422,
    "POST /api/templates": 422,
    "POST /api/templates/validate": 422,
    "POST /api/templates/{template_id}/preview": 422,
    "POST /api/templates/{template_id}/variants": 422,
    "POST /api/views": 422,
    "POST /api/wa/accounts/{account_id}/connect": 404,
    "POST /api/wa/accounts/{account_id}/pair": 422,
    "POST /api/wa/check": 422,
    "PUT /api/companies/{entity_id}/custom-values": 404,
    "PUT /api/contacts/{entity_id}/custom-values": 404,
    "PUT /api/deals/{entity_id}/custom-values": 404,
}


def mutating_routes(app: Any) -> list[str]:
    return sorted(
        f"{method.upper()} {path}"
        for path, ops in app.openapi()["paths"].items()
        for method in ops
        if method in MUTATING
    )


def call(client: TestClient, route: str) -> int:
    method, path = route.split(" ", 1)
    return client.request(method, re.sub(r"\{[^}]+\}", "X", path), json={}).status_code


def test_role_matrix_operator(admin: TestClient, operator: TestClient, app: Any) -> None:
    routes = [r for r in mutating_routes(app) if r not in PUBLIC]
    undecided = sorted(set(routes) - ADMIN_ONLY - set(OPERATOR))
    assert not undecided, f"mutating routes without a role decision: {undecided}"
    assert not (ADMIN_ONLY & set(OPERATOR))
    observed = {r: call(operator, r) for r in routes}
    expected = {r: 403 if r in ADMIN_ONLY else OPERATOR[r] for r in routes}
    assert observed == expected
    anonymous = TestClient(app)
    assert {r: call(anonymous, r) for r in routes} == dict.fromkeys(routes, 401)


def test_operator_cannot_update_companies_through_an_import(
    admin: TestClient, operator: TestClient, monkeypatch: Any
) -> None:
    first = upload_workbook(admin, workbook_bytes(HEADERS, rows()))
    assert admin.post(f"/api/imports/{first['import_id']}/commit", json={}).status_code == 200
    changed = rows()
    changed[0][2] = "جدة"
    again = upload_workbook(operator, workbook_bytes(HEADERS, changed))
    taken: list[str] = []
    real = backups.create
    monkeypatch.setattr(backups, "create", lambda *a, **k: taken.append("x") or real(*a, **k))
    r = operator.post(f"/api/imports/{again['import_id']}/commit", json={"mode": "update_and_append"})
    assert r.status_code == 403 and err(r) == "forbidden" and taken == []  # refused before any backup
    r = operator.post(
        f"/api/imports/{again['import_id']}/commit", json={"mode": "review", "decisions": {"2": "update"}}
    )
    assert r.status_code == 403
    r = operator.post(f"/api/imports/{again['import_id']}/commit", json={"mode": "append"})  # append-only
    assert r.status_code == 200, r.text
    assert r.json()["rows_updated"] == 0


def test_a_used_template_or_an_active_campaign_cannot_be_deleted(admin: TestClient) -> None:
    tpl = admin.post("/api/templates", json={"name": "قالب", "body": "مرحباً {{ company.name }}"}).json()
    camp = admin.post("/api/campaigns", json={"name": "حملة", "template_id": tpl["id"]}).json()
    assert err(admin.delete(f"/api/templates/{tpl['id']}")) == "template_in_use"
    from app.db.session import write_session
    from app.models import Campaign

    with write_session() as s:
        s.get(Campaign, camp["id"]).status = "paused"
    assert err(admin.delete(f"/api/campaigns/{camp['id']}")) == "campaign_active"
    assert admin.post(f"/api/campaigns/{camp['id']}/abort").json()["status"] == "aborted"
    assert admin.delete(f"/api/campaigns/{camp['id']}").status_code == 204
    assert admin.delete(f"/api/templates/{tpl['id']}").status_code == 204


# ---- the pre-import backup runs outside the write lock -----------------------------------------------
def test_the_pre_import_backup_does_not_hold_the_write_lock(admin: TestClient, monkeypatch: Any) -> None:
    held: list[bool] = []
    real = backups.create

    def spy(*args: Any, **kwargs: Any) -> Any:
        held.append(write_lock.locked())
        return real(*args, **kwargs)

    monkeypatch.setattr(backups, "create", spy)
    a = upload_workbook(admin, workbook_bytes(HEADERS, rows()))
    r = admin.post(f"/api/imports/{a['import_id']}/commit", json={})
    assert r.status_code == 200, r.text
    assert held == [False] and r.json()["backup_path"]
    assert admin.post(f"/api/imports/{a['import_id']}/commit", json={}).json()["error"]["code"] == (
        "import_already_committed"
    )
    assert len(held) == 1  # refused before taking a second backup


# ---- the timestamp is signed; seen ids survive a restart ---------------------------------------------
def test_a_captured_event_cannot_be_replayed(admin: TestClient, settings: Settings) -> None:
    acc = connected_account()
    payload = {"wa_message_id": "RP-1", "jid": "966551230000@s.whatsapp.net", "text": "مرحبا", "timestamp": 1}
    secret = admin.app.state.secrets.webhook_secret
    body, headers = signed_event(secret, "message.received", payload, acc, event_id="EVT-RP")
    assert admin.post("/internal/wa/events", content=body, headers=headers).status_code == 200
    # the same signed body with a fresh timestamp: the signature covers the old one
    fresh = {**headers, "X-Gateway-Timestamp": str(int(time.time()) + 5)}
    r = admin.post("/internal/wa/events", content=body, headers=fresh)
    assert r.status_code == 401 and err(r) == "invalid_signature"
    # an unsigned-timestamp signature (the old scheme) is refused too
    import hashlib
    import hmac

    old = {
        **headers,
        "X-Gateway-Signature": "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest(),
    }
    assert admin.post("/internal/wa/events", content=body, headers=old).status_code == 401
    # a restart: the ids seen in the last 30 minutes come back from data\wa_seen_events.json
    path = Path(settings.data_dir) / wa_gateway.SEEN_EVENTS_FILE
    seen_events.dump(path)
    seen_events.clear()
    assert seen_events.load(path) >= 1 and "EVT-RP" in seen_events
    r = admin.post("/internal/wa/events", content=body, headers=headers)
    assert r.status_code == 200 and r.json() == {"ok": True, "duplicate": True}
    assert sign(secret, body, headers["X-Gateway-Timestamp"]) == headers["X-Gateway-Signature"]
    with read_session() as s:
        assert len(list(s.scalars(select(Message)))) == 1


def test_seen_event_ids_are_flushed_by_the_running_api(settings: Settings, fake_gateway: Any) -> None:
    from app.main import create_app

    path = Path(settings.data_dir) / wa_gateway.SEEN_EVENTS_FILE
    app = create_app(settings)
    with TestClient(app):
        seen_events.add("EVT-SHUTDOWN")
    data = path.read_text(encoding="utf-8")  # written at shutdown (and every 5 s while running)
    assert "EVT-SHUTDOWN" in data


# ---- gateway health ----------------------------------------------------------------------------------
def test_gateway_health_reports_a_token_mismatch_and_a_growing_outbox(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    connected_account()
    wa_gateway._outbox_trend.update(pending=None, growing=0)
    ok = asyncio.run(wa_gateway.gateway_health())
    assert ok["status"] == "ok" and "reason" not in ok
    assert all("phone" not in a for a in ok["accounts"])  # no numbers in the unauthenticated health
    fake_gateway.token_ok = False
    bad = asyncio.run(wa_gateway.gateway_health())
    assert (
        bad["status"] == "error" and bad["reason"] == "token_mismatch" and "secrets.json" in bad["message_ar"]
    )
    fake_gateway.token_ok = True
    for pending in (3, 5, 9, 14):
        fake_gateway.outbox = {"pending": pending, "dead": 0, "delivered": 10, "failing_accounts": ["acc"]}
        out = asyncio.run(wa_gateway.gateway_health())
    assert out["status"] == "degraded" and out["reason"] == "outbox_growing"
    fake_gateway.outbox = {"pending": 150, "dead": 0, "delivered": 10, "failing_accounts": []}
    assert asyncio.run(wa_gateway.gateway_health())["reason"] == "outbox_backlog"
    fake_gateway.outbox = {"pending": 0, "dead": 0, "delivered": 10, "failing_accounts": []}
    assert asyncio.run(wa_gateway.gateway_health())["status"] == "ok"


def test_a_new_secrets_file_while_a_gateway_runs_is_reported(admin: TestClient) -> None:
    def gateway(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"ok": True, "accounts": []})

    client = wa_gateway.GatewayClient("http://127.0.0.1:1", "t", transport=httpx.MockTransport(gateway))
    wa_gateway.set_client(client)
    asyncio.run(wa_gateway._warn_new_secrets(admin.app, force=True))
    with read_session() as s:
        note = s.scalar(select(Notification).where(Notification.kind == "wa.gateway_secrets"))
        assert note is not None and "أعد تشغيل بوابة واتساب" in note.body
    assert admin.app.state.secrets_created is True  # a fresh data folder: this API created secrets.json


# ---- docs need a session when LAN access is enabled --------------------------------------------------
def test_docs_are_open_on_loopback_or_without_lan(client: TestClient) -> None:
    assert client.get("/openapi.json").status_code == 200
    body = client.get("/health").json()
    for account in (body["components"].get("gateway") or {}).get("accounts") or []:
        assert "phone" not in account


def test_docs_need_a_session_with_lan_enabled(tmp_path: Path, template_db: Path) -> None:
    import shutil

    from app.main import create_app
    from tests.conftest import bootstrap, make_settings

    s = make_settings(
        tmp_path, lan_enabled=True, gateway_url="http://127.0.0.1:9", ollama_url="http://127.0.0.1:9"
    )
    s.ensure_dirs()
    shutil.copyfile(template_db, s.db_path)
    app = create_app(s)
    with TestClient(app) as c:  # TestClient's host is "testclient": a LAN client, not loopback
        assert c.get("/openapi.json").status_code == 401
        assert c.get("/docs").status_code == 401
        bootstrap(c)
        assert c.get("/openapi.json").status_code == 200 and c.get("/docs").status_code == 200
        assert c.get("/health").status_code == 200  # health stays open (no numbers in it)
    loopback = TestClient(app, client=("127.0.0.1", 50000))
    with loopback:
        assert loopback.get("/openapi.json").status_code == 200


# ---- per-account lockout, persisted ------------------------------------------------------------------
def test_login_lockout_per_account_survives_a_restart(tmp_path: Path) -> None:
    now = [1000.0]
    state = tmp_path / "login-throttle.json"
    t = LoginThrottle(state_path=state, account_max_failures=20, clock=lambda: now[0])
    for i in range(20):  # 20 different addresses, one account
        assert t.retry_after(f"10.0.0.{i}", "Admin@SalesAI.local") is None
        t.fail(f"10.0.0.{i}", "admin@salesai.local ")
    assert t.retry_after("10.0.0.99", "admin@salesai.local") is not None
    assert t.retry_after("10.0.0.99", "other@salesai.local") is None
    again = LoginThrottle(state_path=state, account_max_failures=20, clock=lambda: now[0])  # a restart
    assert again.retry_after("10.0.0.100", "ADMIN@salesai.local") is not None
    now[0] += 3601
    assert again.retry_after("10.0.0.100", "admin@salesai.local") is None


def test_login_route_locks_the_account(admin: TestClient, app: Any) -> None:
    app.state.login_throttle = LoginThrottle(max_failures=1000, account_max_failures=3)
    c = TestClient(app)
    for _ in range(3):
        assert (
            c.post("/api/auth/login", json={"email": ADMIN["email"], "password": "wrong-pass-1"}).status_code
            == 401
        )
    r = c.post("/api/auth/login", json={"email": ADMIN["email"], "password": ADMIN["password"]})
    assert r.status_code == 429 and err(r) == "too_many_attempts"
    assert login_client  # the helper stays importable for other tests


# ---- the mirror copy leaves the WhatsApp session keys out --------------------------------
def test_backup_mirror_excludes_gateway_auth_by_default(admin: TestClient, settings: Settings) -> None:
    auth = Path(settings.root) / "gateway" / "auth" / "acc1"
    auth.mkdir(parents=True)
    (auth / "creds.json").write_text('{"secret": true}', encoding="utf-8")
    mirror = Path(settings.root) / "mirror"
    assert admin.put("/api/settings/backup", json={"value": {"mirror_path": str(mirror)}}).status_code == 200
    result = backups.create("test")
    with zipfile.ZipFile(result.path) as z:
        assert "gateway/auth/acc1/creds.json" in z.namelist()
    with zipfile.ZipFile(result.mirror_path) as z:
        names = z.namelist()
        assert not any(n.startswith("gateway/auth/") for n in names) and "crm.sqlite" in names
        manifest = __import__("json").loads(z.read("backup-manifest.json"))
        assert manifest["includes"]["gateway_auth"] == 0 and manifest["mirror_excluded"] == ["gateway/auth"]
        assert z.testzip() is None
    admin.put("/api/settings/backup", json={"value": {"mirror_include_auth": True}})
    with zipfile.ZipFile(backups.create("test").mirror_path) as z:
        assert "gateway/auth/acc1/creds.json" in z.namelist()
