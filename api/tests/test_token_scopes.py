"""Token scopes. ``intake`` (the default) reaches only the lead intake and the
health check; ``write`` must be confirmed; whatever the scope, a token never pairs a WhatsApp number, sends
a message or an e-mail, exports, reads the memory bundle, touches backups or settings, runs AI generation,
launches / resumes a campaign or reviews website requests. Checked over every route of the OpenAPI
document, so a new route gets a decision."""

from __future__ import annotations

import re
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.principal import token_refusal
from app.core.token_routes import INTAKE, NEVER, READ, TOKEN_ROUTES, WRITE, decision_for
from app.integrations import intake
from tests.conftest import err
from tests.test_api_tokens import bearer, make_token

TOKEN_CODES = {"token_forbidden", "token_read_only", "token_scope"}
PEOPLE_ONLY = (
    "/api/auth",
    "/api/shifts",
    "/api/notifications",
    "/api/tokens",
    "/api/webhooks",
    "/api/email/settings",
)
# What no token may call, whatever its scope, as METHOD + OpenAPI path.
DENIED = {
    "GET /api/wa/accounts/{account_id}/qr",
    "POST /api/wa/accounts/{account_id}/connect",
    "POST /api/wa/accounts/{account_id}/pair",
    "POST /api/wa/accounts/{account_id}/logout",
    "POST /api/wa/accounts/{account_id}/disconnect",
    "POST /api/conversations/{conversation_id}/messages",
    "GET /api/exports/companies.csv",
    "GET /api/exports/companies.xlsx",
    "GET /api/exports/contacts.xlsx",
    "GET /api/memory/bundle",
    "POST /api/memory/ask",
    "GET /api/backups",
    "POST /api/backups",
    "GET /api/backups/{name}/download",
    "POST /api/backups/{name}/restore",
    "PUT /api/settings/{key}",
    "POST /api/ai/call-notes",
    "GET /api/ai/digest",
    "POST /api/ai/extract-contacts",
    "POST /api/ai/hook",
    "POST /api/ai/objection",
    "POST /api/ai/opening-drafts",
    "POST /api/ai/proofread",
    "POST /api/ai/shift-summary",
    "POST /api/ai/template-variants",
    "POST /api/ai/thread-summary",
    "POST /api/ai/triage",
    "POST /api/email/draft",
    "POST /api/email/send",
    "POST /api/email/test",
    "POST /api/voice/transcribe",
    "POST /api/voice/memo",
    "POST /api/campaigns/{campaign_id}/launch",
    "POST /api/campaigns/{campaign_id}/resume",
    "POST /api/campaigns/{campaign_id}/send-next-now",
    "POST /api/companies/{company_id}/intake/merge",
    "POST /api/companies/{company_id}/intake/dismiss",
}
INTAKE_ALLOWED = {"POST /api/intake/lead", "GET /api/health"}


def api_routes(app: Any) -> list[str]:
    return sorted(
        f"{method.upper()} {path}"
        for path, ops in app.openapi()["paths"].items()
        if path.startswith("/api/")
        for method in ops
        if method in ("get", "post", "put", "patch", "delete")
    )


def denied(route: str) -> bool:
    _, path = route.split(" ", 1)
    return route in DENIED or any(path == p or path.startswith(p + "/") for p in PEOPLE_ONLY)


def call(client: TestClient, route: str) -> tuple[int, str | None]:
    method, path = route.split(" ", 1)
    r = client.request(method, re.sub(r"\{[^}]+\}", "X", path), json={})
    code = None
    if r.headers.get("content-type", "").startswith("application/json"):
        body = r.json()
        if isinstance(body, dict) and isinstance(body.get("error"), dict):
            code = body["error"].get("code")
    return r.status_code, code


@pytest.fixture
def tokens(admin: TestClient, app: Any) -> dict[str, TestClient]:
    intake.reset_rate_limits()
    return {
        "intake": bearer(app, make_token(admin, name="موقع", scopes=["intake"])["token"]),
        "read": bearer(app, make_token(admin, name="قراءة", scopes=["read"])["token"]),
        "write": bearer(app, make_token(admin, name="كتابة", scopes=["write"])["token"]),
    }


def test_every_denied_route_exists(app: Any) -> None:
    routes = set(api_routes(app))
    assert DENIED <= routes, sorted(DENIED - routes)
    assert INTAKE_ALLOWED <= routes


def test_the_scope_table_is_complete_over_the_openapi_document(app: Any) -> None:
    """A new route must get a row in app/core/token_routes.py before it ships (unknown paths are refused)."""

    routes = set(api_routes(app))
    table = {k for k in TOKEN_ROUTES if k != "GET /api/ws"}
    assert sorted(routes - table) == [], "routes without a token decision"
    assert sorted(table - routes) == [], "token decisions for routes that no longer exist"
    for route, decision in TOKEN_ROUTES.items():
        assert decision in (NEVER, INTAKE, READ, WRITE), route
        method = route.split(" ", 1)[0]
        assert decision != WRITE or method != "GET", route
        assert (decision == NEVER) == denied(route) or route == "GET /api/ws", route
    assert decision_for("GET", "/api/never-heard-of") == NEVER  # fail closed
    assert decision_for("HEAD", "/api/health") == INTAKE
    assert decision_for("GET", "/api/companies/facets") == READ  # a literal row beats {company_id}
    assert decision_for("POST", "/api/companies/C1/intake/merge") == NEVER


def test_scope_matrix_over_every_route(app: Any, tokens: dict[str, TestClient]) -> None:
    routes = api_routes(app)
    problems: list[str] = []
    for route in routes:
        method = route.split(" ", 1)[0]
        for scope, client in tokens.items():
            status, code = call(client, route)
            refused = status == 403 and code in TOKEN_CODES
            if denied(route):
                expected = True
                if refused and code != "token_forbidden":
                    problems.append(f"{scope} {route}: {code} (want token_forbidden)")
            elif scope == "intake":
                expected = route not in INTAKE_ALLOWED
            elif scope == "read":
                expected = method != "GET"
            else:
                expected = False
            if refused != expected:
                problems.append(f"{scope} {route}: {status} {code} (refused={refused}, want {expected})")
    assert not problems, "\n".join(problems)


def test_token_refusal_codes() -> None:
    assert token_refusal("/api/companies", "GET", ("intake",)) == (
        "token_scope",
        "هذا المفتاح مخصص لاستقبال طلبات الموقع فقط",
    )
    assert token_refusal("/api/intake/lead", "POST", ("intake",)) is None
    assert token_refusal("/api/health", "GET", ("intake",)) is None
    assert token_refusal("/api/companies", "POST", ("read",))[0] == "token_read_only"
    assert token_refusal("/api/intake/lead", "POST", ("intake", "read")) is None
    assert token_refusal("/api/conversations/C1", "GET", ("read",)) is None  # reading a thread is fine
    assert token_refusal("/api/conversations/C1/messages", "POST", ("read", "write"))[0] == "token_forbidden"
    assert token_refusal("/api/ai/suggestions/S1/accept", "POST", ("read", "write")) is None
    assert token_refusal("/api/settings", "GET", ("read",)) is None


def test_intake_is_the_default_scope_and_write_needs_confirmation(admin: TestClient, app: Any) -> None:
    r = admin.post("/api/tokens", json={"name": "موقع الشركة"})
    assert r.status_code == 201 and r.json()["scopes"] == ["intake"]
    site = bearer(app, r.json()["token"])
    intake.reset_rate_limits()
    assert site.post("/api/intake/lead", json={"company_name": "شركة من الموقع"}).status_code == 201
    assert site.get("/api/health").status_code == 200
    r = site.get("/api/companies")
    assert r.status_code == 403 and err(r) == "token_scope"
    r = admin.post("/api/tokens", json={"name": "كتابة", "scopes": ["write"]})
    assert r.status_code == 422 and err(r) == "confirm_write_required"
    r = admin.post("/api/tokens", json={"name": "كتابة", "scopes": ["write"], "confirm_write": True})
    assert r.status_code == 201 and r.json()["scopes"] == ["read", "write"]
    reader = admin.post("/api/tokens", json={"name": "قراءة", "scopes": ["read"]}).json()
    r = admin.patch(f"/api/tokens/{reader['id']}", json={"scopes": ["read", "write"]})
    assert r.status_code == 422 and err(r) == "confirm_write_required"
    r = admin.patch(f"/api/tokens/{reader['id']}", json={"scopes": ["write"], "confirm_write": True})
    assert r.status_code == 200 and r.json()["scopes"] == ["read", "write"]
    r = admin.patch(f"/api/tokens/{reader['id']}", json={"scopes": ["intake", "read"]})
    assert r.status_code == 200 and r.json()["scopes"] == ["intake", "read"]
