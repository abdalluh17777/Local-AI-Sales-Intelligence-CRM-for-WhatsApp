"""Outbound webhooks: CRUD, emitted events, signed delivery, retry schedule, test call."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.time import ensure_utc, now_utc
from app.db.session import SessionLocal, write_session
from app.integrations import webhooks
from app.integrations.events import emit
from app.models import OutboundWebhook, WebhookDelivery
from tests.conftest import err


class Receiver:
    """An httpx.MockTransport that records requests and answers with ``status``."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.status = 200

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return httpx.Response(self.status, json={"ok": self.status < 300})

    def bodies(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.requests]


@pytest.fixture
def receiver(monkeypatch: pytest.MonkeyPatch) -> Iterator[Receiver]:
    rec = Receiver()
    monkeypatch.setattr(webhooks, "_transport", httpx.MockTransport(rec.handler))
    monkeypatch.setattr(webhooks, "AUTO_DELIVER", False)
    yield rec


def make_hook(admin: TestClient, events: list[str] | None = None, **extra: Any) -> dict[str, Any]:
    r = admin.post(
        "/api/webhooks", json={"url": "https://crm-hooks.example.com/in", "events": events or ["*"], **extra}
    )
    assert r.status_code == 201, r.text
    return r.json()


def deliver(admin: TestClient, now: Any = None) -> int:
    return admin.portal.call(webhooks.deliver_due, now)


def test_webhook_crud_and_validation(admin: TestClient, receiver: Receiver) -> None:
    events = admin.get("/api/webhooks/events").json()
    assert {e["event"] for e in events} == {
        "inbox.reply",
        "inbox.opt_out",
        "deal.won",
        "deal.lost",
        "campaign.completed",
        "contact.created",
    }
    hook = make_hook(admin, ["contact.created", "deal.won"])
    assert (
        hook["secret"]
        and hook["secret_hint"].endswith("…")
        and hook["events"] == ["contact.created", "deal.won"]
    )
    listed = admin.get("/api/webhooks").json()
    assert listed[0]["secret"] is None and listed[0]["pending"] == 0
    bad = admin.post("/api/webhooks", json={"url": "ftp://x.example", "events": ["deal.won"]})
    assert bad.status_code == 422 and err(bad) == "invalid_url"
    bad = admin.post("/api/webhooks", json={"url": "https://x.example/h", "events": ["nope"]})
    assert bad.status_code == 422 and err(bad) == "invalid_events"
    rotated = admin.patch(f"/api/webhooks/{hook['id']}", json={"rotate_secret": True}).json()
    assert rotated["secret"] and rotated["secret"] != hook["secret"]
    assert admin.patch(f"/api/webhooks/{hook['id']}", json={"is_active": False}).json()["is_active"] is False
    assert admin.delete(f"/api/webhooks/{hook['id']}").status_code == 204
    assert admin.get("/api/webhooks").json() == []


def test_operator_cannot_manage_webhooks(operator: TestClient) -> None:
    assert operator.get("/api/webhooks").status_code == 403
    assert (
        operator.post("/api/webhooks", json={"url": "https://x.example", "events": ["*"]}).status_code == 403
    )


def test_contact_created_is_delivered_signed(admin: TestClient, receiver: Receiver) -> None:
    hook = make_hook(admin, ["contact.created"])
    company = admin.post("/api/companies", json={"name": "شركة الويب هوك"}).json()
    contact = admin.post(
        "/api/contacts",
        json={"company_id": company["id"], "full_name": "سعد", "channels": [{"value_raw": "0551112233"}]},
    ).json()
    assert deliver(admin) == 1
    req = receiver.requests[0]
    body = req.content
    payload = json.loads(body)
    assert payload["event"] == "contact.created" and payload["data"]["contact_id"] == contact["id"]
    assert payload["data"]["company_name"] == "شركة الويب هوك"
    assert payload["data"]["channels"] == [{"kind": "mobile", "value": "+966551112233"}]
    assert req.headers["X-SalesAI-Event"] == "contact.created"
    ts = req.headers["X-SalesAI-Timestamp"]
    assert webhooks.verify(hook["secret"], ts, body, req.headers["X-SalesAI-Signature"])
    assert not webhooks.verify("wrong-secret-0000000", ts, body, req.headers["X-SalesAI-Signature"])
    with SessionLocal() as s:
        d = s.scalars(select(WebhookDelivery)).one()
        assert d.status == "delivered" and d.attempts == 1 and d.response_code == 200
        wh = s.get(OutboundWebhook, hook["id"])
        assert wh.last_status == "200" and wh.last_delivered_at is not None and wh.failures == 0
    assert deliver(admin) == 0  # nothing left
    deliveries = admin.get(f"/api/webhooks/{hook['id']}/deliveries").json()
    assert [d["status"] for d in deliveries] == ["delivered"]


def test_unsubscribed_and_inactive_webhooks_get_nothing(admin: TestClient, receiver: Receiver) -> None:
    make_hook(admin, ["deal.won"])
    off = make_hook(admin, ["*"], is_active=False)
    admin.post("/api/contacts", json={"full_name": "بلا شركة", "channels": [{"value_raw": "0551112244"}]})
    with SessionLocal() as s:
        assert s.scalars(select(WebhookDelivery)).all() == []
    assert off["is_active"] is False


def test_failures_follow_the_retry_schedule_then_fail(admin: TestClient, receiver: Receiver) -> None:
    hook = make_hook(admin, ["contact.created"])
    receiver.status = 500
    admin.post("/api/contacts", json={"full_name": "إعادة", "channels": [{"value_raw": "0551112255"}]})
    now = now_utc()
    for attempt, minutes in enumerate(webhooks.RETRY_MINUTES, start=1):
        assert deliver(admin, now) == 1
        with SessionLocal() as s:
            d = s.scalars(select(WebhookDelivery)).one()
            assert d.status == "pending" and d.attempts == attempt and d.response_code == 500
            wait = ensure_utc(d.next_attempt_at) - now_utc()
            assert timedelta(minutes=minutes) - timedelta(seconds=30) < wait <= timedelta(minutes=minutes)
            now = ensure_utc(d.next_attempt_at) + timedelta(seconds=1)
        assert deliver(admin, now - timedelta(seconds=2)) == 0  # not due yet
    assert deliver(admin, now) == 1
    with SessionLocal() as s:
        d = s.scalars(select(WebhookDelivery)).one()
        assert (
            d.status == "failed" and d.attempts == webhooks.MAX_ATTEMPTS == 5 and d.last_error == "HTTP 500"
        )
        assert s.get(OutboundWebhook, hook["id"]).failures == 5
    assert len(receiver.requests) == 5


def test_test_endpoint_reports_the_answer(admin: TestClient, receiver: Receiver) -> None:
    hook = make_hook(admin)
    r = admin.post(f"/api/webhooks/{hook['id']}/test")
    assert r.status_code == 200 and r.json()["delivered"] is True and r.json()["response_code"] == 200
    assert receiver.bodies()[0]["event"] == "webhook.test"
    receiver.status = 404
    r = admin.post(f"/api/webhooks/{hook['id']}/test").json()
    assert r["delivered"] is False and r["response_code"] == 404 and r["error"] == "HTTP 404"
    assert admin.post("/api/webhooks/nope/test").status_code == 404


def test_deal_won_and_lost_are_emitted(admin: TestClient, receiver: Receiver) -> None:
    make_hook(admin, ["deal.won", "deal.lost"])
    company = admin.post("/api/companies", json={"name": "شركة الصفقات"}).json()
    won = admin.post(
        "/api/deals", json={"company_id": company["id"], "title": "صفقة 1", "plan": "basic"}
    ).json()
    lost = admin.post(
        "/api/deals", json={"company_id": company["id"], "title": "صفقة 2", "plan": "basic"}
    ).json()
    assert admin.post(f"/api/deals/{won['id']}/won").status_code == 200
    assert admin.post(f"/api/deals/{lost['id']}/lost", json={"lost_reason": "السعر"}).status_code == 200
    assert deliver(admin) == 2
    events = {b["event"]: b["data"] for b in receiver.bodies()}
    assert events["deal.won"]["deal_id"] == won["id"] and events["deal.won"]["company_name"] == "شركة الصفقات"
    assert events["deal.lost"]["lost_reason"] == "السعر"


def test_emit_is_transactional_and_never_raises(admin: TestClient, receiver: Receiver) -> None:
    make_hook(admin, ["contact.created"])
    with SessionLocal() as s:
        assert emit(s, "contact.created", {"x": 1}) == 1
        s.rollback()  # the caller's transaction failed: nothing is queued
    assert emit(None, "contact.created", {}) == 0  # type: ignore[arg-type]  (logged, not raised)
    assert emit(SessionLocal(), "nope", {}) == 0
    with SessionLocal() as s:
        assert s.scalars(select(WebhookDelivery)).all() == []


def test_worker_switch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(webhooks, "AUTO_DELIVER", None)
    assert webhooks.worker_active() is False  # under pytest
    monkeypatch.setattr(webhooks, "AUTO_DELIVER", True)
    assert webhooks.worker_active() is True


def test_campaign_completed_is_emitted(admin: TestClient, receiver: Receiver) -> None:
    from app.campaigns.service import complete_if_done
    from app.models import Campaign

    make_hook(admin, ["campaign.completed"])
    with write_session() as s:
        c = Campaign(
            name="حملة مكتملة", status="running", personalization_mode="variables", approval_mode="review_all"
        )
        s.add(c)
        s.flush()
        assert complete_if_done(s, c) is True
    assert deliver(admin) == 1
    data = receiver.bodies()[0]["data"]
    assert data["name"] == "حملة مكتملة" and data["sent"] == 0
