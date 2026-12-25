# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""review regressions (receipt race, AI hooks vs the write lock, step edits, error paths)."""

from __future__ import annotations

import time
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from app.campaigns import dispatcher
from app.core.time import now_utc
from app.db.session import read_session, write_lock, write_session
from app.models import (
    CampaignRecipient,
    Conversation,
    Enrollment,
    Message,
    ScheduledSend,
    SequenceStep,
    WaAccount,
)
from app.wa import hooks
from app.wa.state import in_flight
from tests.conftest import err
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    next_business_day,
    person,
    post_event,
    wp4_settings,
)
from tests.test_dispatcher import launch_campaign, sends, three, tick


def status(client: TestClient, acc: str, wa_id: str, jid: str) -> dict[str, Any]:
    payload = {
        "wa_message_id": wa_id,
        "status": "sent",
        "from_me": True,
        "jid": jid,
        "timestamp": int(time.time()),
    }
    return post_event(client, "message.status", payload, acc).json()


def test_receipt_for_a_jid_with_a_send_in_flight_is_parked_not_adopted(admin: TestClient) -> None:
    acc = connected_account()
    jid = "966551110000@s.whatsapp.net"
    with write_session() as s:
        conv = Conversation(wa_account_id=acc, wa_jid=jid, state="awaiting_reply")
        s.add(conv)
        s.flush()
        old = Message(
            conversation_id=conv.id,
            direction="outbound",
            body="قديمة",
            status="queued",
            raw_json={"unknown_delivery": True},
            occurred_at=now_utc() - timedelta(hours=1),
        )
        s.add(old)
        s.flush()
        old_id = old.id
    in_flight.add(jid)
    assert status(admin, acc, "NEW-SEND", jid)["pending"] is True  # belongs to the send in progress
    in_flight.discard(jid)
    with read_session() as s:
        assert s.get(Message, old_id).wa_message_id is None
    assert status(admin, acc, "LATE-OLD", jid)["message_id"] == old_id  # nothing in flight: settles the 504


def test_ai_hooks_never_run_under_the_write_lock(admin: TestClient) -> None:
    seen: list[tuple[str, bool]] = []

    async def writer(session: Any, company: Any, contact: Any, context: dict) -> str:
        seen.append(("writer", write_lock.locked()))
        return "جملة مخصصة"

    async def proofreader(session: Any, text: str, placeholders: list[str]) -> dict:
        seen.append(("proofread", write_lock.locked()))
        return {"corrected_text": text, "changes": [], "tone_flags": []}

    hooks.register_hook_writer(writer)
    hooks.register_proofreader(proofreader)
    acc = connected_account()
    p = person(admin, "شركة القفل", "0551112220")
    tpl = admin.post(
        "/api/templates", json={"name": "ق", "body": "أهلاً {{ contact.first_name }}. {{ ai_hook }}"}
    )
    camp = admin.post(
        "/api/campaigns",
        json={
            "name": "ق",
            "template_id": tpl.json()["id"],
            "wa_account_ids": [acc],
            "personalization_mode": "variables+ai_hook",
        },
    ).json()
    admin.post(f"/api/campaigns/{camp['id']}/audience", json={"filter": {"company_ids": [p["company_id"]]}})
    out = admin.post(f"/api/campaigns/{camp['id']}/render").json()
    assert out["green"] == 1
    rid = admin.get(f"/api/campaigns/{camp['id']}/recipients").json()["items"][0]["id"]
    r = admin.patch(
        f"/api/campaigns/{camp['id']}/recipients/{rid}", json={"rendered_text": "أهلاً خالد، نص معدّل."}
    )
    assert r.status_code == 200 and r.json()["preflight"]["render"]["edited"] is True
    assert seen == [("writer", False), ("proofread", False), ("proofread", False)]


def test_editing_sequence_steps_keeps_their_rows(admin: TestClient) -> None:
    tpl = admin.post("/api/templates", json={"name": "خ", "body": "متابعة {{ company.name }}"}).json()
    steps = [
        {"delay_days": 2, "template_id": tpl["id"]},
        {"delay_days": 5, "relative_to": "read", "template_id": tpl["id"]},
    ]
    seq = admin.post("/api/sequences", json={"name": "س", "steps": steps}).json()
    ids = [s["id"] for s in seq["steps"]]
    r = admin.patch(
        f"/api/sequences/{seq['id']}", json={"steps": [{**steps[0], "delay_days": 3}, steps[1], steps[0]]}
    )
    out = r.json()["steps"]
    assert [s["id"] for s in out[:2]] == ids and out[0]["delay_days"] == 3 and len(out) == 3
    r = admin.patch(f"/api/sequences/{seq['id']}", json={"steps": steps[:1]})
    assert [s["id"] for s in r.json()["steps"]] == ids[:1]
    with read_session() as s:
        assert len(list(s.scalars(select(SequenceStep)))) == 1


def test_a_failure_to_record_a_sent_message_never_resends_it(
    admin: TestClient, fake_gateway: FakeGatewayClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    acc = connected_account()
    cid = launch_campaign(admin, acc, three(admin)[:1], next_business_day(10))
    t = sends(cid)[0].send_at + timedelta(seconds=1)

    def broken(*_: Any) -> dict:
        raise RuntimeError("disk full")

    monkeypatch.setattr(dispatcher, "record_success", broken)
    out = tick(t)
    assert out["results"][0]["record_failed"] is True
    ss = sends(cid)[0]
    assert ss.status == "sent" and ss.last_error.startswith("record_failed") and ss.locked_at is None
    tick(t + timedelta(minutes=15))
    assert len(fake_gateway.sent) == 1
    with read_session() as s:
        assert s.scalar(select(CampaignRecipient)).status == "sent"


def test_errors_before_sending_retry_and_db_busy_costs_no_attempt(
    admin: TestClient, fake_gateway: FakeGatewayClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    acc = connected_account()
    cid = launch_campaign(admin, acc, three(admin)[:1], next_business_day(10))
    t = sends(cid)[0].send_at + timedelta(seconds=1)
    errors: list[Exception] = [OperationalError("SELECT", {}, Exception("locked")), RuntimeError("bug")]

    real_prepare = dispatcher.prepare

    def flaky(session: Any, ss_id: str, now: Any) -> Any:
        if errors:
            raise errors.pop(0)
        return real_prepare(session, ss_id, now)

    monkeypatch.setattr(dispatcher, "prepare", flaky)
    tick(t)
    ss = sends(cid)[0]
    assert ss.status == "scheduled" and ss.attempts == 0 and ss.send_at == sends(cid)[0].send_at
    tick(t + timedelta(seconds=1))
    ss = sends(cid)[0]
    assert ss.status == "scheduled" and ss.attempts == 1 and ss.send_at > t + timedelta(minutes=1)
    tick(ss.send_at + timedelta(seconds=1))
    assert sends(cid)[0].status == "sent" and len(fake_gateway.sent) == 1


def test_sequence_steps_go_out_on_a_connected_account(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    gone = connected_account(label="قديم", status="logged_out", is_default=False)
    live = connected_account(label="حالي")
    p = person(admin, "شركة الحساب", "0551112233")
    with write_session() as s:
        s.add(
            Conversation(
                wa_account_id=gone, wa_jid=p["jid"], contact_id=p["contact_id"], company_id=p["company_id"]
            )
        )
    tpl = admin.post("/api/templates", json={"name": "ح", "body": "متابعة {{ company.name }}"}).json()
    seq = admin.post(
        "/api/sequences", json={"name": "ح", "steps": [{"delay_days": 0, "template_id": tpl["id"]}]}
    ).json()
    admin.post(f"/api/sequences/{seq['id']}/enroll", json={"company_ids": [p["company_id"]]})
    tick(next_business_day(10))
    assert [x["account_id"] for x in fake_gateway.sent] == [live]
    with read_session() as s:
        assert s.scalar(select(ScheduledSend)).wa_account_id == live
        assert s.scalar(select(Enrollment)).state == "completed"
        assert s.get(WaAccount, gone).status == "logged_out"


def test_send_next_now_respects_the_campaign_daily_cap(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    # 96 h: two recipients at one a day need two business days whatever day the test runs (from a Thursday,
    # 48 h ends on Saturday and the planner rightly answers window_too_small; same as test_dispatcher)
    cid = launch_campaign(admin, acc, three(admin)[:2], next_business_day(10), hours=96, daily_cap=1)
    assert admin.post(f"/api/campaigns/{cid}/send-next-now").json()["sent"] is True
    r = admin.post(f"/api/campaigns/{cid}/send-next-now")
    assert r.status_code == 409 and err(r) == "daily_cap_reached"
    assert len(fake_gateway.sent) == 1


def test_first_message_typed_on_the_phone_gets_a_followup_date(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة الجوال", "0551113344")
    payload = {
        "wa_message_id": "PH-1",
        "jid": p["jid"],
        "from_me": True,
        "text": "مرحبا",
        "timestamp": int(time.time()),
    }
    conv_id = post_event(admin, "message.sent_elsewhere", payload, acc).json()["conversation_id"]
    with read_session() as s:
        conv = s.get(Conversation, conv_id)
        assert conv.state == "awaiting_reply"
        assert timedelta(days=4, hours=23) < conv.awaiting_until - now_utc() <= timedelta(days=5)
