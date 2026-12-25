# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""Crash safety of locked rows, a reply during the send window,
the «send next now» audit row, sequence steps through the campaign rules and the
"connecting for 30 minutes" notification."""

from __future__ import annotations

import asyncio
import time
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.campaigns import dispatcher
from app.core.time import now_utc
from app.db.session import read_session, write_session
from app.models import (
    AuditLog,
    CampaignRecipient,
    Conversation,
    Enrollment,
    Message,
    Notification,
    ScheduledSend,
    Sequence,
    SequenceStep,
)
from app.wa import hooks
from app.wa.db import run_write
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    next_business_day,
    person,
    post_event,
    wp4_settings,
)
from tests.test_dispatcher import launch_campaign, sends, tick
from tests.test_gateway_webhook import inbound


def one_campaign(admin: TestClient) -> tuple[str, str, dict[str, str], ScheduledSend]:
    acc = connected_account()
    p = person(admin, "شركة الإرسال", "0551237001")
    cid = launch_campaign(admin, acc, [p], next_business_day(10))
    return acc, cid, p, sends(cid)[0]


def notes(kind: str) -> list[Notification]:
    with read_session() as s:
        return list(s.scalars(select(Notification).where(Notification.kind == kind)))


# ---- a locked row is never re-sent blindly -----------------------------------------------------------
def test_a_crash_after_the_gateway_accepted_never_resends(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc, cid, p, ss = one_campaign(admin)
    t = ss.send_at + timedelta(seconds=1)
    assert asyncio.run(run_write(dispatcher.pick_due, t)) == [ss.id]
    prep = asyncio.run(run_write(dispatcher.prepare, ss.id, t))
    # the placeholder is written in the transaction that prepared the send
    with read_session() as s:
        ph = s.get(Message, prep["message_id"])
        assert ph.status == "queued" and ph.raw_json["placeholder"] is True
        assert ph.raw_json["scheduled_send_id"] == ss.id and ph.wa_message_id is None
    # the gateway sends it, then the API process dies before recording anything
    sent = asyncio.run(fake_gateway.send(acc, prep["jid"], text=prep["text"]))
    # restart: the dispatcher's startup reconciliation closes every locked row (stale_only=False)
    assert asyncio.run(run_write(dispatcher.reconcile_locked, now_utc(), stale_only=False)) == 1
    tick(t + timedelta(minutes=1))
    tick(t + timedelta(minutes=15))
    assert len(fake_gateway.sent) == 1  # never a second opening message
    with read_session() as s:
        row = s.get(ScheduledSend, ss.id)
        assert row.status == "sent" and row.last_error == "unknown_after_restart"
        msgs = list(s.scalars(select(Message)))
        assert len(msgs) == 1 and msgs[0].id == prep["message_id"]
        m = msgs[0]
        assert (
            m.status == "queued"
            and m.raw_json["unknown_delivery"] is True
            and m.error == "unknown_after_restart"
        )
        assert s.scalar(select(CampaignRecipient)).status == "sent"
        assert s.get(Conversation, m.conversation_id).state == "awaiting_reply"
    assert notes("campaign.unknown_delivery")[0].title == "تحقق من آخر رسالة قبل التوقف"
    # the receipt of the message that did go out settles it
    r = post_event(
        admin,
        "message.status",
        {
            "wa_message_id": sent["wa_message_id"],
            "status": "delivered",
            "from_me": True,
            "jid": p["jid"],
            "timestamp": int(time.time()),
        },
        acc,
    )
    assert r.status_code == 200
    with read_session() as s:
        m = s.get(Message, prep["message_id"])
        assert m.wa_message_id == sent["wa_message_id"] and m.status == "delivered"
        assert m.raw_json["unknown_delivery"] is False
        assert s.scalar(select(CampaignRecipient)).status == "delivered"


def test_a_row_locked_for_ten_minutes_is_closed_not_resent(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    _, cid, _, ss = one_campaign(admin)
    t = ss.send_at + timedelta(minutes=12)
    with write_session() as s:
        row = s.get(ScheduledSend, ss.id)
        row.status, row.locked_at = "locked", t - timedelta(minutes=11)
    out = tick(t)
    assert out["picked"] == 0 and fake_gateway.sent == []
    with read_session() as s:
        row = s.get(ScheduledSend, ss.id)
        assert row.status == "sent" and row.last_error == "unknown_after_restart"
        m = s.scalar(select(Message))
        assert m.raw_json["unknown_delivery"] is True and m.body  # the approved text is kept as the trace
    assert tick(t + timedelta(minutes=20))["picked"] == 0 and fake_gateway.sent == []


def test_a_gateway_refusal_removes_the_placeholder(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    from app.wa.gateway import GatewayError

    _, cid, _, ss = one_campaign(admin)
    fake_gateway.send_errors.append(GatewayError("wa_error", "رفض", 502))
    tick(ss.send_at + timedelta(seconds=1))
    with read_session() as s:
        assert s.scalar(select(Message)) is None  # nothing went out: no trace left behind
        assert s.scalar(select(Conversation)) is None  # nor the empty conversation the placeholder opened
        assert s.get(ScheduledSend, ss.id).status == "scheduled"
    tick(sends(cid)[0].send_at + timedelta(seconds=1))  # the retry goes out normally
    assert len(fake_gateway.sent) == 1
    with read_session() as s:
        assert s.scalar(select(Message)).status == "sent" and s.scalar(select(Conversation)) is not None


# ---- a reply that lands while the message is being sent ----------------------------------------------
def test_a_reply_during_the_send_is_recorded_truthfully(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc, cid, p, ss = one_campaign(admin)
    fake_gateway.before_send = lambda account_id, jid: inbound(
        admin, acc, p["jid"], "نعم مهتمون، أرسلوا التفاصيل"
    )
    tick(ss.send_at + timedelta(seconds=1))
    assert len(fake_gateway.sent) == 1  # the gateway call had started: it went out
    with read_session() as s:
        r = s.scalar(select(CampaignRecipient))
        assert r.status == "replied" and r.message_id
        assert any(x["code"] == "sent_during_reply" for x in r.preflight_json["reasons"])
        m = s.get(Message, r.message_id)
        assert m.status == "sent" and m.wa_message_id
        assert s.get(ScheduledSend, ss.id).status == "sent"


def test_a_reply_before_the_gateway_call_stops_the_send(
    admin: TestClient, fake_gateway: FakeGatewayClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    acc, cid, p, ss = one_campaign(admin)
    real = dispatcher.still_sendable

    def reply_first(session: Any, prep: dict[str, Any]) -> Any:
        inbound(admin, acc, p["jid"], "نعم مهتمون")  # lands after prepare, before the gateway call
        return real(session, prep)

    monkeypatch.setattr(dispatcher, "still_sendable", reply_first)
    out = tick(ss.send_at + timedelta(seconds=1))
    assert fake_gateway.sent == [] and out["results"][0]["skip"] == "recheck: recipient_skipped"
    with read_session() as s:
        row = s.get(ScheduledSend, ss.id)
        assert row.status == "cancelled" and row.last_error == "recheck: recipient_skipped"
        assert s.scalar(select(CampaignRecipient)).status == "skipped"
        assert [m.direction for m in s.scalars(select(Message))] == ["inbound"]  # placeholder removed


def test_send_next_now_is_audited(admin: TestClient, fake_gateway: FakeGatewayClient) -> None:
    _, cid, _, ss = one_campaign(admin)
    r = admin.post(f"/api/campaigns/{cid}/send-next-now")  # bypasses the planner's gap and hours
    assert r.status_code == 200, r.text
    me = admin.get("/api/auth/me").json()["user"]["id"]
    with read_session() as s:
        row = s.scalar(select(AuditLog).where(AuditLog.action == "campaign.send_next_now"))
        assert row is not None and row.actor_user_id == me and row.entity_id == cid
        assert row.after_json["scheduled_send_id"] == ss.id


# ---- sequences through the campaign rules ----------------------------------------------
def _sequence(admin: TestClient, body: str, phone: str = "0551237101") -> dict[str, Any]:
    acc = connected_account()
    p = person(admin, "شركة التسلسل", phone)
    tpl = admin.post("/api/templates", json={"name": f"t-{time.monotonic_ns()}", "body": body}).json()
    seq = admin.post(
        "/api/sequences", json={"name": "س", "steps": [{"delay_days": 0, "template_id": tpl["id"]}]}
    ).json()
    r = admin.post(f"/api/sequences/{seq['id']}/enroll", json={"company_ids": [p["company_id"]]})
    assert r.json()["enrolled"] == 1, r.text
    return {"acc": acc, "p": p, "seq": seq, "eid": r.json()["enrollment_ids"][0]}


def test_a_first_sequence_step_with_a_link_is_blocked(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    ctx = _sequence(admin, "مرحبا {{ company.name }}، التفاصيل على https://memar.example")
    out = tick(next_business_day(10))
    assert out["materialised"] == 1 and fake_gateway.sent == []
    with read_session() as s:
        e = s.get(Enrollment, ctx["eid"])
        assert e.state == "paused" and e.stop_reason == "link_not_allowed"
        assert s.scalar(select(ScheduledSend)).status == "cancelled"
        assert s.scalar(select(Message)) is None
    assert notes("sequence.paused")[0].title == "توقف تسلسل: رابط في رسالة أولى"


def test_a_sequence_step_after_another_sequence_is_blocked(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    ctx = _sequence(admin, "متابعة {{ company.name }}")
    with write_session() as s:  # another sequence wrote to this number two days ago
        other = Sequence(name="أخرى")
        s.add(other)
        s.flush()
        step = SequenceStep(sequence_id=other.id, step_order=0, delay_rule="days_after_send", delay_days=0)
        s.add(step)
        conv = Conversation(
            wa_account_id=ctx["acc"],
            wa_jid=ctx["p"]["jid"],
            company_id=ctx["p"]["company_id"],
            state="awaiting_reply",
        )
        s.add(conv)
        s.flush()
        s.add(
            Message(
                conversation_id=conv.id,
                direction="outbound",
                body="متابعة سابقة",
                status="delivered",
                sequence_step_id=step.id,
                occurred_at=now_utc() - timedelta(days=2),
            )
        )
    tick(next_business_day(10))
    assert fake_gateway.sent == []
    with read_session() as s:
        e = s.get(Enrollment, ctx["eid"])
        assert e.state == "paused" and e.stop_reason == "recent_contact"


def test_sequence_proofreading_red_blocks_and_yellow_sends(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    verdicts = [
        {
            "corrected_text": "x",
            "changes": [],
            "tone_flags": ["عبارة ممنوعة: «نضمن»"],
            "flags": ["forbidden:نضمن"],
        },
        {
            "corrected_text": "x",
            "changes": [{"from": "a", "to": "b", "reason": "إملاء"}],
            "tone_flags": [],
            "flags": [],
        },
    ]

    async def proofreader(session: Any, text: str, placeholders: list[str]) -> dict[str, Any]:
        return verdicts.pop(0)

    hooks.register_proofreader(proofreader)
    red = _sequence(admin, "نضمن لكم {{ company.name }}")
    tick(next_business_day(10))
    assert fake_gateway.sent == []
    with read_session() as s:
        e = s.get(Enrollment, red["eid"])
        assert e.state == "paused" and e.stop_reason == "proofread_red"
    assert notes("sequence.paused")[0].title == "توقف تسلسل: التدقيق رفض نص الخطوة"
    yellow = _sequence(admin, "متابعة {{ company.name }}", phone="0551237102")
    tick(next_business_day(10) + timedelta(minutes=5))
    assert [x["jid"] for x in fake_gateway.sent] == [yellow["p"]["jid"]]
    with read_session() as s:
        m = s.scalar(select(Message).where(Message.sequence_step_id.is_not(None)))
        assert m.raw_json["proofread"]["changes"] == 1  # suggestions are kept, the approved text is sent


def test_ai_hook_in_a_sequence_template_renders_empty(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    _sequence(admin, "متابعة {{ ai_hook }} بخصوص {{ company.name }}")
    tick(next_business_day(10))
    assert fake_gateway.sent[0]["text"] == "متابعة بخصوص شركة التسلسل"


def test_an_account_stuck_connecting_notifies_once(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    t0 = now_utc()
    r = post_event(admin, "connection.update", {"state": "connecting", "reason": "connection_lost"}, acc)
    assert r.status_code == 200
    assert tick(t0 + timedelta(minutes=10))["connecting_alerts"] == 0
    assert tick(t0 + timedelta(minutes=31))["connecting_alerts"] == 1
    assert tick(t0 + timedelta(minutes=45))["connecting_alerts"] == 0
    assert len(notes("wa.connecting_stuck")) == 1
    # connected again, then a new episode: one more notification after 30 minutes
    post_event(admin, "connection.update", {"state": "connected", "phone": "+966500000000"}, acc)
    post_event(admin, "connection.update", {"state": "connecting", "reason": "connection_lost"}, acc)
    t1 = now_utc()
    assert tick(t1 + timedelta(minutes=29))["connecting_alerts"] == 0
    assert tick(t1 + timedelta(minutes=32))["connecting_alerts"] == 1
