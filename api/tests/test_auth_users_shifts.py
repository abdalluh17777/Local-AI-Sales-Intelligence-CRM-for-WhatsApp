"""Auth, sessions, throttle, WebSocket auth, users admin rules, shifts and settings."""

from __future__ import annotations

import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.core.security import COOKIE_NAME
from app.db.session import write_session
from app.services.notifications import notify
from tests.conftest import ADMIN, OPERATOR, bootstrap, err, login_client


# ---- bootstrap / login / logout ---------------------------------------------------------------------------
def test_needs_bootstrap_then_bootstrap_creates_admin(client: TestClient) -> None:
    assert client.get("/api/auth/status").json() == {"needs_bootstrap": True}
    user = bootstrap(client)
    assert user["role"] == "admin" and user["email"] == ADMIN["email"] and user["is_active"] is True
    assert set(user) == {"id", "name", "email", "role", "is_active", "last_login_at", "created_at"}
    assert client.get("/api/auth/status").json() == {"needs_bootstrap": False}
    me = client.get("/api/auth/me").json()
    assert me["user"]["id"] == user["id"] and me["active_shift"] is None


def test_bootstrap_cookie_flags(client: TestClient) -> None:
    r = client.post("/api/auth/bootstrap", json=ADMIN)
    cookie = r.headers["set-cookie"]
    assert cookie.startswith(f"{COOKIE_NAME}=")
    lowered = cookie.lower()
    assert "httponly" in lowered and "samesite=strict" in lowered and "secure" not in lowered
    assert "max-age=43200" in lowered


def test_bootstrap_only_once(admin: TestClient) -> None:
    r = admin.post("/api/auth/bootstrap", json={**ADMIN, "email": "second@salesai.local"})
    assert r.status_code == 409 and err(r) == "already_bootstrapped"


def test_bootstrap_validation_envelope(client: TestClient) -> None:
    r = client.post("/api/auth/bootstrap", json={"name": "x", "email": "bad", "password": "short"})
    assert r.status_code == 422
    body = r.json()["error"]
    assert body["code"] == "validation" and body["message_ar"] == "بيانات غير صالحة"
    locs = {tuple(e["loc"]) for e in body["detail"]}
    assert ("body", "email") in locs and ("body", "password") in locs


def test_login_logout_me(admin: TestClient, app: FastAPI) -> None:
    other = TestClient(app)
    assert other.get("/api/auth/me").status_code == 401
    r = other.post("/api/auth/login", json={"email": ADMIN["email"].upper(), "password": ADMIN["password"]})
    assert r.status_code == 200 and r.json()["user"]["last_login_at"]
    assert other.get("/api/auth/me").status_code == 200
    assert other.post("/api/auth/logout").status_code == 204
    other.cookies.clear()
    assert other.get("/api/auth/me").status_code == 401


def test_logout_invalidates_session_server_side(admin: TestClient, app: FastAPI) -> None:
    stolen = admin.cookies.get(COOKIE_NAME)
    assert admin.post("/api/auth/logout").status_code == 204
    replay = TestClient(app, cookies={COOKIE_NAME: stolen})
    r = replay.get("/api/auth/me")
    assert r.status_code == 401 and err(r) == "auth_required"


def test_wrong_password_and_tampered_cookie(admin: TestClient, app: FastAPI) -> None:
    c = TestClient(app)
    r = c.post("/api/auth/login", json={"email": ADMIN["email"], "password": "wrong-password"})
    assert r.status_code == 401 and err(r) == "invalid_credentials"
    forged = TestClient(app, cookies={COOKIE_NAME: "abc.def.ghi"})
    assert forged.get("/api/companies").status_code == 401


def test_protected_route_requires_cookie(client: TestClient) -> None:
    r = client.get("/api/companies")
    assert r.status_code == 401
    assert r.json() == {"error": {"code": "auth_required", "message_ar": "يلزم تسجيل الدخول", "detail": None}}


def test_login_throttle_and_cli_reset(admin: TestClient, app: FastAPI, settings) -> None:
    c = TestClient(app)
    for _ in range(10):
        assert (
            c.post("/api/auth/login", json={"email": ADMIN["email"], "password": "nope-nope-1"}).status_code
            == 401
        )
    r = c.post("/api/auth/login", json={"email": ADMIN["email"], "password": ADMIN["password"]})
    assert r.status_code == 429 and err(r) == "too_many_attempts" and int(r.headers["retry-after"]) > 0
    from app.cli import main as cli_main
    from app.core.config import set_settings

    set_settings(settings)
    time.sleep(0.02)
    assert cli_main(["reset-login-throttle"]) == 0
    r = c.post("/api/auth/login", json={"email": ADMIN["email"], "password": ADMIN["password"]})
    assert r.status_code == 200


# ---- WebSocket --------------------------------------------------------------------------------------------
def test_ws_rejects_without_cookie(client: TestClient) -> None:
    with pytest.raises(WebSocketDisconnect) as info, client.websocket_connect("/api/ws") as ws:
        ws.receive_json()
    assert info.value.code == 4401


def test_ws_accepts_with_cookie_and_receives_notifications(admin: TestClient) -> None:
    me = admin.get("/api/auth/me").json()["user"]
    with admin.websocket_connect("/api/ws") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello" and hello["payload"]["user_id"] == me["id"] and hello["at"]
        with write_session() as s:
            notify(s, me["id"], "test", "مرحبا", "نص", "/x")
        msg = ws.receive_json()
        assert msg["type"] == "notification" and msg["payload"]["title"] == "مرحبا"
        ws.send_text("ping")
        assert ws.receive_json()["type"] == "pong"


# ---- users ------------------------------------------------------------------------------------------------
def test_users_admin_only(operator: TestClient, admin: TestClient) -> None:
    r = operator.get("/api/users")
    assert r.status_code == 403 and err(r) == "forbidden"
    assert operator.post("/api/users", json={**OPERATOR, "email": "x@y.example"}).status_code == 403
    users = admin.get("/api/users").json()
    assert {u["role"] for u in users} == {"admin", "operator"}


def test_create_user_duplicate_email(admin: TestClient) -> None:
    assert admin.post("/api/users", json=OPERATOR).status_code == 201
    r = admin.post("/api/users", json={**OPERATOR, "email": OPERATOR["email"].upper()})
    assert r.status_code == 409 and err(r) == "email_taken"


def test_admin_cannot_deactivate_self_or_demote_last_admin(admin: TestClient) -> None:
    me = admin.get("/api/auth/me").json()["user"]
    r = admin.patch(f"/api/users/{me['id']}", json={"is_active": False})
    assert r.status_code == 409 and err(r) == "cannot_deactivate_self"
    r = admin.patch(f"/api/users/{me['id']}", json={"role": "operator"})
    assert r.status_code == 409 and err(r) == "last_admin"
    second = admin.post("/api/users", json={**OPERATOR, "role": "admin"}).json()
    r = admin.patch(f"/api/users/{me['id']}", json={"role": "operator"})
    assert r.status_code == 200 and r.json()["role"] == "operator"
    assert second["role"] == "admin"


def test_deactivated_user_loses_sessions_and_cannot_login(
    operator: TestClient, admin: TestClient, app: FastAPI
) -> None:
    op_id = operator.get("/api/auth/me").json()["user"]["id"]
    r = admin.patch(f"/api/users/{op_id}", json={"is_active": False, "name": "موقوف"})
    assert r.status_code == 200 and r.json()["is_active"] is False
    assert operator.get("/api/auth/me").status_code == 401
    c = TestClient(app)
    r = c.post("/api/auth/login", json={"email": OPERATOR["email"], "password": OPERATOR["password"]})
    assert r.status_code == 401


def test_password_change_by_admin(operator: TestClient, admin: TestClient, app: FastAPI) -> None:
    op_id = operator.get("/api/auth/me").json()["user"]["id"]
    assert admin.patch(f"/api/users/{op_id}", json={"password": "short"}).status_code == 422
    assert admin.patch(f"/api/users/{op_id}", json={"password": "New-Password-2026"}).status_code == 200
    assert operator.get("/api/auth/me").status_code == 401
    login_client(app, OPERATOR["email"], "New-Password-2026")


# ---- shifts -----------------------------------------------------------------------------------------------
def test_shift_start_end_and_current(admin: TestClient) -> None:
    assert admin.get("/api/shifts/current").json() == {"shift": None}
    shift = admin.post("/api/shifts/start").json()
    assert shift["ended_at"] is None and shift["user_name"] == ADMIN["name"]
    assert admin.get("/api/shifts/current").json()["shift"]["id"] == shift["id"]
    assert admin.get("/api/auth/me").json()["active_shift"]["id"] == shift["id"]
    r = admin.post("/api/shifts/start")
    assert r.status_code == 409 and err(r) == "shift_open"
    ended = admin.post(
        f"/api/shifts/{shift['id']}/end", json={"handover_note": "تم الاتصال بثلاث شركات"}
    ).json()
    assert ended["ended_at"] and ended["handover_note"] == "تم الاتصال بثلاث شركات"
    assert admin.post(f"/api/shifts/{shift['id']}/end", json={}).status_code == 409
    assert admin.get("/api/shifts/current").json() == {"shift": None}


def test_starting_a_shift_auto_closes_another_users_shift(admin: TestClient, operator: TestClient) -> None:
    first = admin.post("/api/shifts/start").json()
    second = operator.post("/api/shifts/start").json()
    shifts = admin.get("/api/shifts?limit=10").json()
    by_id = {s["id"]: s for s in shifts}
    assert by_id[first["id"]]["ended_at"] is not None
    assert by_id[first["id"]]["handover_note"] == "أُغلقت تلقائياً عند بدء وردية جديدة"
    assert by_id[second["id"]]["ended_at"] is None
    assert shifts[0]["id"] == second["id"]
    audit = admin.get(f"/api/audit?entity_type=shift&entity_id={first['id']}").json()["items"]
    assert any(a["action"] == "shift.auto_close" for a in audit)


def test_operator_cannot_end_someone_elses_shift(admin: TestClient, operator: TestClient) -> None:
    shift = admin.post("/api/shifts/start").json()
    r = operator.post(f"/api/shifts/{shift['id']}/end", json={})
    assert r.status_code == 403
    assert operator.post("/api/shifts/NOPE/end", json={}).status_code == 404


# ---- settings ---------------------------------------------------------------------------------------------
def test_settings_defaults_seeded(admin: TestClient) -> None:
    s = admin.get("/api/settings").json()
    assert s["business_hours"] == {
        "days": [0, 1, 2, 3, 4],
        "start": "09:30",
        "end": "16:30",
        "timezone": "Asia/Riyadh",
    }
    assert s["sending_policy"]["min_gap_seconds"] == 90 and s["sending_policy"]["kill_switch"] is False
    assert s["sending_policy"]["warmup"] == [{"days": 7, "cap": 15}, {"days": 7, "cap": 30}]
    assert "توقف" in s["opt_out_keywords"] and "unsubscribe" in s["opt_out_keywords"]
    assert "أوقفوا الرسائل" in s["opt_out_phrases"] and "remove me" in s["opt_out_phrases"]
    assert s["ai"]["model"] == "crm-assistant" and s["ai"]["temperature_drafts"] == 0.7
    assert s["backup"] == {"nightly_at": "02:00", "keep": 30, "mirror_path": "", "mirror_include_auth": False}
    assert s["lan_enabled"] is False and s["brand"]["company"] == "معمار"


def test_settings_validation_and_admin_only(admin: TestClient, operator: TestClient) -> None:
    assert operator.get("/api/settings").status_code == 200
    r = operator.put("/api/settings/sending_policy", json={"value": {"kill_switch": True}})
    assert r.status_code == 403
    r = admin.put("/api/settings/business_hours", json={"value": {"start": "17:00", "end": "09:00"}})
    assert r.status_code == 422 and err(r) == "validation"
    r = admin.put("/api/settings/sending_policy", json={"value": {"jitter_pct": 400}})
    assert r.status_code == 422
    r = admin.put("/api/settings/sending_policy", json={"value": {"kill_switch": True}})
    assert r.status_code == 200 and r.json()["value"]["kill_switch"] is True
    assert admin.get("/api/settings").json()["sending_policy"]["min_gap_seconds"] == 90
    assert admin.put("/api/settings/nope", json={"value": 1}).status_code == 404
    assert admin.put("/api/settings/opt_out_keywords", json={"value": []}).status_code == 422
    assert admin.put("/api/settings/lan_enabled", json={"value": "yes"}).status_code == 422
    audit = admin.get("/api/audit?action=setting.update").json()["items"]
    assert audit and audit[0]["after_json"]["value"]["kill_switch"] is True
