"""``seed-demo``: a complete fictional data set in an empty database, and never on top of real data."""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import demo
from app.core.config import get_settings
from app.db import session as db_session
from app.models import ContactChannel
from app.models.whatsapp import Message
from app.services import pipelines
from app.services.seed import seed_reference_data


def _seed() -> dict[str, int]:
    with db_session.write_session() as session:
        settings = get_settings()
        seed_reference_data(session, settings.model)
        pipelines.seed_sales_reference(session)
        return demo.seed_demo(session, root=settings.root)


def test_demo_data_fills_every_screen(client: TestClient) -> None:
    counts = _seed()
    assert counts["companies"] == len(demo.COMPANIES) and counts["deals"] == len(demo.DEALS)
    login = client.post("/api/auth/login", json={"email": demo.ADMIN_EMAIL, "password": demo.DEMO_PASSWORD})
    assert login.status_code == 200, login.text
    for path in ("companies", "contacts", "deals", "tasks", "campaigns", "conversations"):
        res = client.get(f"/api/{path}")
        assert res.status_code == 200, (path, res.text)
        body = res.json()
        assert body if isinstance(body, list) else body["items"], path
    assert client.get("/api/search", params={"q": "نوران", "kinds": "companies"}).json()["companies"]


def test_demo_data_is_fictional_and_not_in_the_future(client: TestClient) -> None:
    from app.core.time import ensure_utc, now_utc

    _seed()
    with db_session.read_session() as session:
        for channel in session.scalars(select(ContactChannel)):
            if channel.kind == "email":
                assert channel.value_raw.endswith(".example")
            else:
                assert re.fullmatch(r"05000010\d\d", channel.value_raw)
        assert all(ensure_utc(m.occurred_at) <= now_utc() for m in session.scalars(select(Message)))


def test_demo_data_refuses_a_database_in_use(client: TestClient) -> None:
    _seed()
    with pytest.raises(demo.DemoError):
        _seed()
