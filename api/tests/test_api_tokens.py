"""API tokens (``/api/tokens``) and ``Authorization: Bearer`` on ``/api/*``."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.principal import reset_touch_cache
from app.core.time import now_utc
from app.db.session import SessionLocal, write_session
from app.models import ApiToken, AuditLog
from tests.conftest import err


def make_token(
    admin: TestClient, name: str = "موقع الشركة", scopes: list[str] | None = None, **extra: Any
) -> dict:
    body: dict[str, Any] = {"name": name, "scopes": scopes or ["read"], **extra}
    if "write" in body["scopes"]:
        body.setdefault("confirm_write", True)  #: a write token is confirmed explicitly
    r = admin.post("/api/tokens", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def bearer(app: Any, token: str) -> TestClient:
    c = TestClient(app)
    c.headers["Authorization"] = f"Bearer {token}"
    return c


def test_token_crud_shows_the_plain_token_once(admin: TestClient) -> None:
    created = make_token(admin, scopes=["read", "write"])
    assert created["token"].startswith("sai_") and created["prefix"] == created["token"][:10]
    assert created["scopes"] == ["read", "write"] and created["is_active"] and not created["expired"]
    listed = admin.get("/api/tokens").json()
    assert [t["id"] for t in listed] == [created["id"]] and listed[0]["token"] is None
    with SessionLocal() as s:
        row = s.get(ApiToken, created["id"])
        assert row.token_hash != created["token"] and len(row.token_hash) == 64  # only the hash is stored
    r = admin.patch(f"/api/tokens/{created['id']}", json={"scopes": ["read"], "name": "قراءة فقط"})
    assert r.status_code == 200 and r.json()["scopes"] == ["read"] and r.json()["token"] is None
    assert admin.delete(f"/api/tokens/{created['id']}").status_code == 204
    assert admin.get("/api/tokens").json() == []
    with SessionLocal() as s:
        actions = [a.action for a in s.scalars(select(AuditLog).where(AuditLog.entity_type == "api_token"))]
    assert actions == ["api_token.create", "api_token.update", "api_token.delete"]


def test_operator_cannot_manage_tokens(operator: TestClient) -> None:
    assert operator.get("/api/tokens").status_code == 403
    assert operator.post("/api/tokens", json={"name": "x"}).status_code == 403


def test_read_token_can_read_but_not_write(admin: TestClient, app: Any) -> None:
    token = make_token(admin, scopes=["read"])["token"]
    api = bearer(app, token)
    r = api.get("/api/companies")
    assert r.status_code == 200 and "items" in r.json()
    r = api.post("/api/companies", json={"name": "شركة من الواجهة"})
    assert r.status_code == 403 and err(r) == "token_read_only"
    assert api.get("/api/users?all=1").status_code == 200  # pickers are open to any principal


def test_write_token_writes_and_is_audited_as_the_token(admin: TestClient, app: Any) -> None:
    token = make_token(admin, name="بوابة الموقع", scopes=["write"])["token"]
    api = bearer(app, token)
    r = api.post("/api/companies", json={"name": "شركة عبر المفتاح"})
    assert r.status_code == 201, r.text
    company = r.json()
    assert company["created_by"] is None  # no user row acted
    with SessionLocal() as s:
        row = s.scalars(
            select(AuditLog).where(AuditLog.action == "company.create", AuditLog.entity_id == company["id"])
        ).one()
        assert row.actor_user_id is None and row.actor_label == "token:بوابة الموقع"
    audit = admin.get("/api/audit", params={"action": "company.create"}).json()["items"]
    assert audit[0]["actor_label"] == "token:بوابة الموقع" and audit[0]["actor_name"] == "token:بوابة الموقع"


def test_write_token_is_never_an_admin_and_people_only_areas_are_closed(admin: TestClient, app: Any) -> None:
    api = bearer(app, make_token(admin, scopes=["read", "write"])["token"])
    company = api.post("/api/companies", json={"name": "شركة للحذف"}).json()
    assert api.delete(f"/api/companies/{company['id']}").status_code == 403  # admin only
    assert api.put("/api/settings/lan_enabled", json={"value": True}).status_code == 403
    for path in ("/api/tokens", "/api/webhooks", "/api/notifications", "/api/auth/me"):
        r = api.get(path)
        assert r.status_code == 403 and err(r) == "token_forbidden", path
    r = api.post("/api/shifts/start", json={})
    assert r.status_code == 403 and err(r) == "token_forbidden"


def test_invalid_revoked_and_expired_tokens_get_401(admin: TestClient, app: Any) -> None:
    assert err(bearer(app, "sai_nope").get("/api/companies")) == "invalid_token"
    created = make_token(admin)
    admin.patch(f"/api/tokens/{created['id']}", json={"is_active": False})
    r = bearer(app, created["token"]).get("/api/companies")
    assert r.status_code == 401 and err(r) == "invalid_token"
    expiring = make_token(admin, name="مؤقت", expires_at=(now_utc() + timedelta(hours=1)).isoformat())
    assert bearer(app, expiring["token"]).get("/api/companies").status_code == 200
    with write_session() as s:
        s.get(ApiToken, expiring["id"]).expires_at = now_utc() - timedelta(minutes=1)
    assert bearer(app, expiring["token"]).get("/api/companies").status_code == 401
    r = admin.post(
        "/api/tokens", json={"name": "x", "expires_at": (now_utc() - timedelta(days=1)).isoformat()}
    )
    assert r.status_code == 422 and err(r) == "invalid_expiry"


def test_last_used_is_recorded_and_cookie_auth_is_unchanged(admin: TestClient, app: Any) -> None:
    reset_touch_cache()
    created = make_token(admin)
    assert bearer(app, created["token"]).get("/api/companies").status_code == 200
    with SessionLocal() as s:
        assert s.get(ApiToken, created["id"]).last_used_at is not None
    assert admin.get("/api/auth/me").status_code == 200  # the cookie session still works
    assert TestClient(app).get("/api/companies").status_code == 401  # no cookie, no token


def test_a_bearer_header_on_a_non_api_path_is_ignored(admin: TestClient, app: Any) -> None:
    r = bearer(app, "sai_nope").get("/health")
    assert r.status_code == 200
