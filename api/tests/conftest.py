"""Shared fixtures: an isolated data directory per test, a migrated template database, logged-in clients.

every test API runs with ``testing=True`` and the gateway URL ``app.wa.gateway.OFFLINE_URL``
(an in-process transport that refuses at once), so a CRM running on this PC is never reached; the env
defaults below also cover the process-wide ``Settings()`` that fixtures restore after a test. Integration
tests that need the real (fake-mode) gateway pass their own URL (``tests.fixtures.gateway.running_stack``)."""

from __future__ import annotations

import os
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.wa.gateway import OFFLINE_URL

os.environ.setdefault("SALESAI_TESTING", "1")
os.environ.setdefault("SALESAI_GATEWAY_URL", OFFLINE_URL)

from app.core.config import Settings, set_settings  # noqa: E402
from app.db import session as db_session  # noqa: E402
from app.main import create_app  # noqa: E402

ADMIN = {"name": "المشرف", "email": "admin@salesai.local", "password": "SalesAI#2026"}
OPERATOR = {
    "name": "مشغل أول",
    "email": "op1@salesai.local",
    "password": "Operator#2026",
    "role": "operator",
}


def make_settings(root: Path, **overrides: Any) -> Settings:
    values: dict[str, Any] = {"testing": True, "gateway_url": OFFLINE_URL, **overrides}
    return Settings(
        root=root,
        data_dir=root / "data",
        web_dist=root / "web" / "dist",
        write_openapi=False,
        log_to_stdout=False,
        **values,
    )


@pytest.fixture(scope="session")
def template_db(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Migrate once; each test copies the file (fast, and every test still starts from head)."""

    root = tmp_path_factory.mktemp("template")
    settings = make_settings(root)
    settings.ensure_dirs()
    db_session.configure(settings)
    db_session.run_migrations(settings)
    db_session.dispose()
    return Path(settings.db_path)


@pytest.fixture
def settings(tmp_path: Path, template_db: Path) -> Settings:
    s = make_settings(tmp_path)
    s.ensure_dirs()
    shutil.copyfile(template_db, s.db_path)
    return s


@pytest.fixture
def app(settings: Settings) -> FastAPI:
    return create_app(settings)


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app) as c:
        yield c
    set_settings(Settings())


def bootstrap(client: TestClient, **overrides: Any) -> dict[str, Any]:
    body = {**ADMIN, **overrides}
    r = client.post("/api/auth/bootstrap", json=body)
    assert r.status_code == 201, r.text
    return r.json()["user"]


@pytest.fixture
def admin(client: TestClient) -> TestClient:
    """``client`` logged in as the bootstrapped admin."""

    bootstrap(client)
    return client


def login_client(app: FastAPI, email: str, password: str) -> TestClient:
    c = TestClient(app)
    r = c.post("/api/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return c


@pytest.fixture
def operator(admin: TestClient, app: FastAPI) -> TestClient:
    """A second client logged in as an operator (the admin client stays logged in)."""

    r = admin.post("/api/users", json=OPERATOR)
    assert r.status_code == 201, r.text
    return login_client(app, OPERATOR["email"], OPERATOR["password"])


def err(response: Any) -> str:
    return response.json()["error"]["code"]
