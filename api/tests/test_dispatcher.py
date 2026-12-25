# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""dispatcher ticks (policy gates, gap, caps, retries, auto-pause, completion), sequences, follow-ups."""

from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.campaigns import dispatcher
from app.core.time import next_business_moment, now_utc
from app.db.session import read_session, write_session
from app.models import (
    Activity,
    Blocklist,
    Campaign,
    CampaignRecipient,
    Conversation,
    Enrollment,
    Message,
    Notification,
    ScheduledSend,
    Task,
    Template,
    WaAccount,
)
from app.wa.gateway import GatewayError, GatewaySendTimeout
from app.wa.state import failures
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    next_business_day,
    person,
    post_event,
    wp4_settings,
)

BODY = "{مرحباً|أهلاً} {{ contact.first_name }}، معكم {{ sender.company }} بخصوص {{ company.name }}."
BH = {"days": [0, 1, 2, 3, 4], "start": "09:30", "end": "16:30", "timezone": "Asia/Riyadh"}


def tick(at: datetime, **kw: Any) -> dict[str, Any]:
    return asyncio.run(dispatcher.tick(at, **kw))


def launch_campaign(
    admin: TestClient,
    acc: str,
    people: list[dict[str, str]],
    start: datetime,
    hours: float = 1,
    **fields: Any,
) -> str:
    tpl = admin.post("/api/templates", json={"name": f"t-{time.monotonic_ns()}", "body": BODY}).json()
    body = {"name": "حملة اختبار", "template_id": tpl["id"], "wa_account_ids": [acc], "min_gap_seconds": 90}
    camp = admin.post("/api/campaigns", json={**body, **fields}).json()
    r = admin.post(
        f"/api/campaigns/{camp['id']}/audience",
        json={"filter": {"company_ids": [p["company_id"] for p in people]}},
    )
    assert r.status_code == 200, r.text
    r = admin.post(
        f"/api/campaigns/{camp['id']}/plan",
        json={"window_start": start.isoformat(), "window_end": (start + timedelta(hours=hours)).isoformat()},
    )
    assert r.status_code == 200, r.text
    assert admin.post(f"/api/campaigns/{camp['id']}/render").status_code == 200
    admin.post(f"/api/campaigns/{camp['id']}/approve-all-green")
    r = admin.post(f"/api/campaigns/{camp['id']}/launch")
    assert r.status_code == 200, r.text
    return camp["id"]


def sends(campaign_id: str) -> list[ScheduledSend]:
    with read_session() as s:
        return list(
            s.scalars(
                select(ScheduledSend)
                .join(CampaignRecipient, CampaignRecipient.id == ScheduledSend.recipient_id)
                .where(CampaignRecipient.campaign_id == campaign_id)
                .order_by(ScheduledSend.send_at)
            )
        )


def last_due(campaign_id: str) -> datetime:
    return max(ss.send_at for ss in sends(campaign_id)) + timedelta(seconds=1)


def three(admin: TestClient) -> list[dict[str, str]]:
    return [person(admin, f"شركة {i}", f"055123450{i}", full_name=f"م. خالد {i}") for i in (1, 2, 3)]


def test_tick_sends_one_per_account_keeps_the_gap_and_completes(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    people = three(admin)
    start = next_business_day(10)
    cid = launch_campaign(admin, acc, people, start)
    t = last_due(cid)
    assert tick(t)["picked"] == 1
    sent = fake_gateway.sent[0]
    assert sent["account_id"] == acc and "خالد" in sent["text"] and "بخصوص شركة" in sent["text"]
    assert 3000 <= sent["typing_ms"] <= 8000
    with read_session() as s:
        m = s.scalar(select(Message))
        assert (
            m.campaign_id == cid
            and m.status == "sent"
            and m.wa_message_id == "FAKE-OUT-1"
            and m.occurred_at == t
        )
        assert m.template_id and m.rendered_from_json["seed"].startswith(str(s.get(Campaign, cid).seed))
        r = s.scalar(select(CampaignRecipient).where(CampaignRecipient.message_id == m.id))
        assert r.status == "sent"
        conv = s.get(Conversation, m.conversation_id)
        assert conv.state == "awaiting_reply" and conv.awaiting_until == t + timedelta(days=5)
        assert conv.company_id == r.company_id and conv.wa_account_id == acc
        assert s.scalar(select(Activity).where(Activity.ref_id == m.id)).kind == "campaign_send"
        assert s.get(Template, m.template_id).sent_count == 1
    assert tick(t)["picked"] == 0  # min gap since the last send
    assert tick(t + timedelta(seconds=91))["picked"] == 1
    result = tick(t + timedelta(seconds=182))
    assert result["picked"] == 1 and result["completed"] == 1
    assert {ss.status for ss in sends(cid)} == {"sent"}
    assert admin.get(f"/api/campaigns/{cid}").json()["status"] == "completed"
    with read_session() as s:
        assert s.scalar(select(Notification).where(Notification.kind == "campaign.completed")) is not None


def test_business_hours_kill_switch_and_disconnected_account_hold_sends(
    admin: TestClient, fake_gateway
) -> None:  # noqa: ANN001
    acc = connected_account()
    cid = launch_campaign(admin, acc, three(admin), next_business_day(10))
    t = last_due(cid)
    assert admin.put("/api/settings/sending_policy", json={"value": {"kill_switch": True}}).status_code == 200
    assert tick(t)["picked"] == 0
    admin.put("/api/settings/sending_policy", json={"value": {"kill_switch": False}})
    with write_session() as s:
        s.get(WaAccount, acc).status = "connecting"
    assert tick(t)["picked"] == 0 and fake_gateway.sent == []
    with write_session() as s:
        s.get(WaAccount, acc).status = "connected"
    assert tick(t)["picked"] == 1


def test_outside_business_hours_rows_wait(admin: TestClient, fake_gateway: FakeGatewayClient) -> None:
    acc = connected_account()
    start = next_business_day(16)  # 16:00 Riyadh, closing at 16:30
    cid = launch_campaign(admin, acc, three(admin)[:2], start, hours=0.4)
    before = [(ss.id, ss.send_at) for ss in sends(cid)]
    assert tick(start + timedelta(minutes=45))["picked"] == 0  # 16:45: closed, less than 2 h late
    assert [(ss.id, ss.send_at) for ss in sends(cid)] == before and fake_gateway.sent == []


def test_daily_caps_account_and_campaign(admin: TestClient, fake_gateway) -> None:  # noqa: ANN001
    acc = connected_account(daily_cap=1)
    cid = launch_campaign(admin, acc, three(admin)[:2], next_business_day(10), hours=96)
    first, second = sends(cid)
    base = next_business_day(10)
    with write_session() as s:  # both on the same morning: the cap must hold the second one
        s.get(ScheduledSend, first.id).send_at = base
        s.get(ScheduledSend, second.id).send_at = base + timedelta(minutes=5)
    t = base + timedelta(minutes=6)
    assert tick(t)["picked"] == 1
    assert tick(t + timedelta(minutes=10))["picked"] == 0  # account cap (1/day) reached
    nxt = next_business_moment(t + timedelta(days=1), BH)
    assert tick(nxt + timedelta(hours=1))["picked"] == 0  # a new day: the row is > 2 h late, re-spread first
    out = tick(nxt + timedelta(hours=1, minutes=5))
    assert out["picked"] == 1, (out, nxt, [(x.status, x.send_at, x.last_error) for x in sends(cid)])
    assert len(fake_gateway.sent) == 2


def test_failures_back_off_then_fail_and_three_in_a_row_pause(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    p = three(admin)
    cid = launch_campaign(admin, acc, p[:1], next_business_day(10))
    t = last_due(cid)
    fake_gateway.send_errors = [GatewayError("wa_error", "رفض", 502) for _ in range(3)]
    tick(t)
    ss = sends(cid)[0]
    assert ss.status == "scheduled" and ss.attempts == 1 and ss.send_at == t + timedelta(minutes=2)
    assert tick(t + timedelta(minutes=1))["picked"] == 0  # backing off
    tick(t + timedelta(minutes=2, seconds=1))
    ss = sends(cid)[0]
    assert ss.attempts == 2 and ss.send_at == t + timedelta(minutes=12, seconds=1)
    tick(t + timedelta(minutes=13))
    ss = sends(cid)[0]
    assert ss.status == "failed" and ss.attempts == 3 and "wa_error" in ss.last_error
    with read_session() as s:
        r = s.scalar(select(CampaignRecipient).where(CampaignRecipient.campaign_id == cid))
        assert r.status == "failed"
        assert s.get(Message, r.message_id).status == "failed"  # visible in the inbox
        c = s.get(Campaign, cid)
        assert c.status == "paused" and c.stats_json["pause_reason"] == "consecutive_failures"
    assert failures.get(acc) == 3


def test_gateway_unavailable_pauses_without_spending_an_attempt(admin: TestClient, fake_gateway) -> None:  # noqa: ANN001
    acc = connected_account()
    cid = launch_campaign(admin, acc, three(admin)[:1], next_business_day(10))
    fake_gateway.unavailable = True
    tick(last_due(cid))
    ss = sends(cid)[0]
    assert ss.status == "scheduled" and ss.attempts == 0 and ss.locked_at is None
    camp = admin.get(f"/api/campaigns/{cid}").json()
    assert camp["status"] == "paused" and camp["stats_json"]["pause_reason"] == "gateway_unavailable"


def test_send_timeout_is_unknown_delivery_and_never_resent(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    cid = launch_campaign(admin, acc, three(admin)[:1], next_business_day(10))
    fake_gateway.send_errors = [GatewaySendTimeout()]
    t = last_due(cid)
    tick(t)
    tick(t + timedelta(minutes=30))
    assert len(fake_gateway.called("send")) == 1
    ss = sends(cid)[0]
    assert ss.status == "sent" and ss.last_error == "unknown_delivery"
    with read_session() as s:
        m = s.scalar(select(Message))
        assert m.status == "queued" and m.wa_message_id is None and m.raw_json["unknown_delivery"] is True
        assert s.scalar(select(CampaignRecipient)).status == "sent"


def test_dispatch_preflight_skips_blocklisted_numbers(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    p = three(admin)
    cid = launch_campaign(admin, acc, p[:2], next_business_day(10))
    first = sends(cid)[0]
    with read_session() as s:
        r = s.get(CampaignRecipient, first.recipient_id)
        blocked = next(x for x in p if x["company_id"] == r.company_id)
    # a block that bypassed the API (POST /api/blocklist now cancels at once, see test_optout): the
    # dispatch-time pre-flight is the last line of defence
    with write_session() as s:
        s.add(Blocklist(value_e164=blocked["phone"], reason="طلب هاتفي", source="manual"))
    t = last_due(cid)
    out = tick(t)
    with read_session() as s:
        assert s.get(ScheduledSend, first.id).status == "cancelled", (
            out,
            s.get(ScheduledSend, first.id).last_error,
        )
        r = s.get(CampaignRecipient, first.recipient_id)
        assert r.status == "opted_out" and "blocklisted" in r.preflight_json["dispatch_blocked"]
    tick(t + timedelta(seconds=1))
    assert [x["jid"] for x in fake_gateway.sent] != [blocked["jid"]] and len(fake_gateway.sent) == 1


def test_stale_locks_are_released_and_late_rows_respread(admin: TestClient, fake_gateway) -> None:  # noqa: ANN001
    acc = connected_account()
    cid = launch_campaign(admin, acc, three(admin)[:2], next_business_day(10))
    t = last_due(cid)
    rows = sends(cid)
    with write_session() as s:
        stuck = s.get(ScheduledSend, rows[0].id)
        stuck.status, stuck.locked_at = "locked", t - timedelta(minutes=11)
        late = s.get(ScheduledSend, rows[1].id)
        late.send_at = t - timedelta(hours=3)
    out = tick(t)
    with read_session() as s:
        assert s.get(ScheduledSend, rows[1].id).send_at > t  # re-spread forward from now
        assert s.get(ScheduledSend, rows[0].id).status in ("scheduled", "sent")
    assert out["picked"] <= 1
    tick(t + timedelta(minutes=5))
    assert any(ss.status == "sent" for ss in sends(cid))


def test_sequence_steps_materialise_send_and_complete(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    connected_account()
    p = person(admin, "شركة التسلسل", "0551239999")
    tpl = admin.post(
        "/api/templates",
        json={"name": "متابعة", "body": "متابعة {{ contact.first_name }} بخصوص {{ company.name }}"},
    ).json()
    seq = admin.post(
        "/api/sequences",
        json={
            "name": "تسلسل",
            "steps": [
                {"delay_days": 0, "relative_to": "send", "template_id": tpl["id"]},
                {"delay_days": 1, "relative_to": "send", "template_id": tpl["id"]},
            ],
        },
    ).json()
    assert [s["relative_to"] for s in seq["steps"]] == ["send", "send"]
    r = admin.post(f"/api/sequences/{seq['id']}/enroll", json={"company_ids": [p["company_id"]]})
    assert r.json()["enrolled"] == 1
    t = next_business_day(10)
    out = tick(t)
    assert out["materialised"] == 1 and out["picked"] == 1
    assert fake_gateway.sent[0]["text"] == "متابعة خالد بخصوص شركة التسلسل"
    with read_session() as s:
        e = s.scalar(select(Enrollment))
        assert e.current_step == 1 and e.state == "active" and e.next_run_at == t + timedelta(days=1)
        assert s.scalar(select(Message)).sequence_step_id is not None
    t2 = next_business_moment(t + timedelta(days=1, minutes=1), BH)
    tick(t2)
    with read_session() as s:
        e = s.scalar(select(Enrollment))
        assert e.state == "completed" and e.current_step == 2
    assert len(fake_gateway.sent) == 2
    enrollments = admin.get(f"/api/enrollments?sequence_id={seq['id']}").json()
    assert enrollments["items"][0]["state"] == "completed" and enrollments["items"][0]["steps_total"] == 2


def test_reply_stops_the_sequence_before_the_next_step(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    p = person(admin, "شركة الرد", "0551238888")
    tpl = admin.post("/api/templates", json={"name": "س", "body": "متابعة {{ company.name }}"}).json()
    seq = admin.post(
        "/api/sequences",
        json={"name": "س", "steps": [{"delay_days": 2, "relative_to": "read", "template_id": tpl["id"]}]},
    ).json()
    eid = admin.post(f"/api/sequences/{seq['id']}/enroll", json={"company_ids": [p["company_id"]]}).json()[
        "enrollment_ids"
    ][0]
    post_event(
        admin,
        "message.received",
        {
            "wa_message_id": "R-1",
            "jid": p["jid"],
            "from_me": False,
            "text": "تمام",
            "timestamp": int(time.time()),
        },
        acc,
    )
    assert admin.get("/api/enrollments").json()["items"][0]["state"] == "stopped_reply"
    tick(next_business_day(10) + timedelta(days=3))
    assert fake_gateway.sent == []
    r = admin.post(f"/api/enrollments/{eid}/stop")
    assert r.status_code == 200 and r.json()["state"] == "stopped_reply"


def test_followup_suggester_creates_one_task(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة الانتظار", "0551237777")
    with write_session() as s:
        s.add(
            Conversation(
                wa_account_id=acc,
                wa_jid=p["jid"],
                company_id=p["company_id"],
                contact_id=p["contact_id"],
                state="awaiting_reply",
                awaiting_until=now_utc() - timedelta(hours=1),
            )
        )
    assert tick(now_utc(), run_followups=True)["followups"] == 1
    assert tick(now_utc(), run_followups=True)["followups"] == 0
    with read_session() as s:
        tasks = list(s.scalars(select(Task)))
        assert len(tasks) == 1 and tasks[0].title == "متابعة مقترحة" and tasks[0].kind == "followup"
        assert tasks[0].company_id == p["company_id"] and "/inbox/" in tasks[0].description
        assert s.scalar(select(Notification).where(Notification.kind == "followup.suggested")) is not None


def test_send_next_now_resume_and_abort(admin: TestClient, fake_gateway: FakeGatewayClient) -> None:
    acc = connected_account()
    cid = launch_campaign(admin, acc, three(admin), next_business_day(10))
    r = admin.post(f"/api/campaigns/{cid}/send-next-now")
    assert r.status_code == 200 and r.json()["sent"] is True, r.text
    assert len(fake_gateway.sent) == 1
    assert admin.post(f"/api/campaigns/{cid}/pause").json()["status"] == "paused"
    assert admin.post(f"/api/campaigns/{cid}/send-next-now").json()["error"]["code"] == "invalid_state"
    with write_session() as s:
        for ss in s.scalars(select(ScheduledSend).where(ScheduledSend.status == "scheduled")):
            ss.send_at = now_utc() - timedelta(hours=5)
    r = admin.post(f"/api/campaigns/{cid}/resume")
    assert r.status_code == 200 and r.json()["replanned"] == 2 and r.json()["campaign"]["status"] == "running"
    assert all(ss.send_at > now_utc() for ss in sends(cid) if ss.status == "scheduled")
    r = admin.post(f"/api/campaigns/{cid}/abort")
    assert r.status_code == 200 and r.json()["status"] == "aborted"
    assert {ss.status for ss in sends(cid)} == {"sent", "cancelled"}
    with read_session() as s:
        assert s.scalar(select(Blocklist)) is None
