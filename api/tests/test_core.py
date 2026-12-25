"""Time helpers, database setup, migrations, secrets, plugins and the health registry."""

from __future__ import annotations

import asyncio
import json
import time
from datetime import UTC, datetime

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text

from app.core import health, plugins
from app.core.config import Settings, load_secrets
from app.core.time import (
    business_seconds_between,
    is_within_business_hours,
    next_business_moment,
    sunday_based_weekday,
    to_riyadh,
)
from app.db import session as db_session
from app.main import create_app, write_openapi
from app.models import Base
from tests.conftest import make_settings


# ---- time -------------------------------------------------------------------------------------------------
def test_business_hours_sunday_to_thursday() -> None:
    sunday_10 = datetime(2026, 10, 4, 7, 0, tzinfo=UTC)  # 10:00 Riyadh, Sunday
    assert sunday_based_weekday(sunday_10) == 0
    assert is_within_business_hours(sunday_10)
    friday_10 = datetime(2026, 10, 2, 7, 0, tzinfo=UTC)
    assert not is_within_business_hours(friday_10)
    sunday_0900 = datetime(2026, 10, 4, 6, 0, tzinfo=UTC)  # 09:00 Riyadh, before 09:30
    assert not is_within_business_hours(sunday_0900)
    sunday_1630 = datetime(2026, 10, 4, 13, 30, tzinfo=UTC)  # 16:30 Riyadh, end is exclusive
    assert not is_within_business_hours(sunday_1630)
    assert to_riyadh(sunday_10).hour == 10


def test_next_business_moment_and_seconds() -> None:
    friday = datetime(2026, 10, 2, 9, 0, tzinfo=UTC)
    nxt = next_business_moment(friday)
    assert to_riyadh(nxt).strftime("%a %H:%M") == "Sun 09:30"
    sunday_start = datetime(2026, 10, 4, 6, 30, tzinfo=UTC)
    monday_start = datetime(2026, 10, 5, 6, 30, tzinfo=UTC)
    assert business_seconds_between(sunday_start, monday_start) == 7 * 3600


# ---- database ----------------------------------------------------------------------------------------------
def test_migrations_create_every_table_and_fts(settings: Settings) -> None:
    fresh = make_settings(settings.root / "fresh")
    fresh.ensure_dirs()
    db_session.configure(fresh)
    db_session.run_migrations(fresh)
    try:
        engine = db_session.get_engine()
        names = set(inspect(engine).get_table_names())
        assert set(Base.metadata.tables) <= names
        assert {"companies_fts", "contacts_fts", "messages_fts", "alembic_version"} <= names
        assert db_session.current_revision() == "0003"
        db_session.run_migrations(fresh)  # idempotent
    finally:
        db_session.dispose()


def test_sqlite_pragmas_and_utc_roundtrip(client: TestClient) -> None:
    with db_session.read_session() as s:
        assert s.execute(text("PRAGMA foreign_keys")).scalar() == 1
        assert s.execute(text("PRAGMA journal_mode")).scalar() == "wal"
        assert s.execute(text("PRAGMA busy_timeout")).scalar() == 5000
    from app.models import Setting

    with db_session.write_session() as s:
        row = s.query(Setting).filter_by(key="brand").one()
        stamp = row.created_at
    assert stamp.tzinfo is not None and stamp.utcoffset().total_seconds() == 0


def test_secrets_created_once_and_reused(tmp_path) -> None:
    s = make_settings(tmp_path)
    first = load_secrets(s)
    second = load_secrets(s)
    assert first == second and len(first.session_secret) >= 40
    data = json.loads(s.secrets_path.read_text(encoding="utf-8"))
    assert set(data) == {"session_secret", "gateway_token", "webhook_secret"}
    assert "redacted" in repr(first)


def test_secrets_missing_keys_are_added(tmp_path) -> None:
    s = make_settings(tmp_path)
    s.secrets_path.parent.mkdir(parents=True, exist_ok=True)
    s.secrets_path.write_text(json.dumps({"gateway_token": "from-gateway"}), encoding="utf-8")
    secrets = load_secrets(s)
    assert secrets.gateway_token == "from-gateway" and secrets.session_secret


# ---- plugins, health, openapi ------------------------------------------------------------------------------
def test_plugin_hooks_and_registered_router(settings: Settings) -> None:
    calls: list[str] = []
    router = APIRouter(prefix="/plugin-test")

    @router.get("/ping")
    def ping() -> dict:
        return {"pong": True}

    internal = APIRouter()

    @internal.get("/internal/plugin-test")
    def internal_ping() -> dict:
        return {"internal": True}

    async def start(app: FastAPI) -> None:
        calls.append("start:" + type(app).__name__)

    def stop() -> None:
        calls.append("stop")

    plugins.on_startup(start)
    plugins.on_shutdown(stop)
    plugins.register_router(router)
    plugins.register_router(internal, internal=True)
    try:
        with TestClient(create_app(settings)) as c:
            assert c.get("/api/plugin-test/ping").json() == {"pong": True}
            assert c.get("/internal/plugin-test").json() == {"internal": True}
        assert calls == ["start:FastAPI", "stop"]
    finally:
        plugins._startup.remove(start)
        plugins._shutdown.remove(stop)
        plugins._routers[:] = [r for r in plugins._routers if r[0] not in (router, internal)]


def test_health_shape_on_both_paths(client: TestClient) -> None:
    for path in ("/health", "/api/health"):
        body = client.get(path).json()
        assert body["status"] == "ok" and body["db"] == "ok"
        assert set(body) == {"status", "version", "time", "db", "components"}


def test_health_answers_fast_when_a_component_hangs(client: TestClient) -> None:
    async def hangs() -> dict:
        await asyncio.sleep(5)
        return {"status": "ok"}

    async def fine() -> str:
        return "ok"

    health.register("slow", hangs)
    health.register("fine", fine)
    try:
        started = time.perf_counter()
        body = client.get("/health").json()
        elapsed = time.perf_counter() - started
        # : assert the shape (the hanging check is reported, not awaited) and a bound that does not
        # depend on a warm registry: well under the check timeout, far under the 5 s hang
        assert body["components"]["slow"]["status"] in ("checking", "unreachable")
        assert body["components"]["fine"]["status"] in ("ok", "checking")
        assert elapsed < health.CHECK_TIMEOUT_SECONDS, elapsed
        time.sleep(1.7)
        body = client.get("/api/health").json()
        assert body["components"]["slow"]["status"] == "unreachable"
        assert body["components"]["fine"]["status"] == "ok"
    finally:
        health.unregister("slow")
        health.unregister("fine")


def test_write_openapi(tmp_path, app: FastAPI) -> None:
    path = tmp_path / "openapi.json"
    assert write_openapi(app, path) is True
    assert write_openapi(app, path) is False
    doc = json.loads(path.read_text(encoding="utf-8"))
    assert "/api/companies" in doc["paths"] and "/api/auth/login" in doc["paths"]


def test_spa_fallback_without_and_with_build(settings: Settings) -> None:
    with TestClient(create_app(settings)) as c:
        r = c.get("/companies/123")
        assert r.status_code == 200 and "الواجهة غير مبنية بعد" in r.text
        assert c.get("/api/does-not-exist").status_code == 404
        assert c.get("/api/does-not-exist").json()["error"]["code"] == "not_found"
    dist = settings.web_dist
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>SPA</html>", encoding="utf-8")
    (dist / "assets" / "app.js").write_text("console.log(1)", encoding="utf-8")
    with TestClient(create_app(settings)) as c:
        assert c.get("/inbox").text == "<html>SPA</html>"
        assert c.get("/assets/app.js").text == "console.log(1)"
        assert "immutable" in c.get("/assets/app.js").headers["cache-control"]
        assert c.get("/../secrets.json").text == "<html>SPA</html>"


@pytest.mark.parametrize("lan, expected", [(False, "127.0.0.1"), (True, "0.0.0.0")])
def test_bind_host_follows_lan_setting(
    client: TestClient, settings: Settings, lan: bool, expected: str
) -> None:
    from app.__main__ import bind_host

    client.post("/api/auth/bootstrap", json={"name": "a", "email": "a@b.example", "password": "x" * 12})
    assert client.put("/api/settings/lan_enabled", json={"value": lan}).status_code == 200
    assert bind_host(settings) == expected
