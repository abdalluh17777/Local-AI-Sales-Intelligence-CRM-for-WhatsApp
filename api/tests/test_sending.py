# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""Manual replies keep a humanised 20 s gap and warn under the kill switch; manual messages count toward the
campaign min gap but not the daily cap; clearing ``warmup_started_on`` restarts the warm-up."""

from __future__ import annotations

from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.campaigns.policy import load_policy, sends_today
from app.core.time import riyadh_today
from app.db.session import read_session, write_session
from app.models import Conversation, Message, WaAccount
from app.wa.sending import KILL_SWITCH_WARNING, MANUAL_MIN_GAP_SECONDS
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    next_business_day,
    person,
    wp4_settings,
)
from tests.test_dispatcher import launch_campaign, sends, tick
from tests.test_gateway_webhook import inbound


def test_manual_replies_keep_a_humanised_gap(admin: TestClient, fake_gateway: FakeGatewayClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة الردود", "0551237201")
    conv_id = inbound(admin, acc, p["jid"], "مرحبا، ما هي المنصة؟")["conversation_id"]
    r = admin.post(f"/api/conversations/{conv_id}/messages", json={"text": "أهلاً بك"})
    assert r.status_code == 201, r.text
    assert fake_gateway.slept == []  # nothing went out on this account before
    r = admin.post(f"/api/conversations/{conv_id}/messages", json={"text": "وهذه التفاصيل"})
    assert r.status_code == 201, r.text
    assert len(fake_gateway.slept) == 1 and MANUAL_MIN_GAP_SECONDS - 5 < fake_gateway.slept[0] <= 20
    assert len(fake_gateway.sent) == 2
    # manual replies are not new conversations: they never count toward the daily cap
    with read_session() as s:
        assert sends_today(s, acc) == 0


def test_kill_switch_is_a_warning_for_manual_replies(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    p = person(admin, "شركة الطوارئ", "0551237202")
    conv_id = inbound(admin, acc, p["jid"], "مرحبا")["conversation_id"]
    r = admin.put("/api/settings/sending_policy", json={"value": {"kill_switch": True}})
    assert r.status_code == 200, r.text
    r = admin.post(f"/api/conversations/{conv_id}/messages", json={"text": "أهلاً"})
    assert r.status_code == 201 and KILL_SWITCH_WARNING in r.json()["warnings"]
    assert len(fake_gateway.sent) == 1


def test_a_manual_reply_counts_toward_the_campaign_min_gap(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    p = person(admin, "شركة الحملة", "0551237203")
    q = person(admin, "شركة الحوار", "0551237204")
    cid = launch_campaign(admin, acc, [p], next_business_day(10))
    t = sends(cid)[0].send_at + timedelta(seconds=1)
    with write_session() as s:  # an operator's reply to someone else, 30 s before the campaign slot
        conv = Conversation(wa_account_id=acc, wa_jid=q["jid"], company_id=q["company_id"], state="engaged")
        s.add(conv)
        s.flush()
        s.add(
            Message(
                conversation_id=conv.id,
                direction="outbound",
                body="رد يدوي",
                status="sent",
                occurred_at=t - timedelta(seconds=30),
                raw_json={"manual": True},
            )
        )
    assert tick(t)["picked"] == 0  # 90 s min gap since the manual reply
    assert tick(t + timedelta(seconds=61))["picked"] == 1
    assert [x["jid"] for x in fake_gateway.sent] == [p["jid"]]


def test_clearing_the_warmup_start_restarts_the_warmup(admin: TestClient) -> None:
    acc = connected_account(warmup_started_on=riyadh_today() - timedelta(days=60))
    assert admin.get(f"/api/wa/accounts/{acc}").json()["cap_today"] == 50
    r = admin.patch(f"/api/wa/accounts/{acc}", json={"warmup_started_on": None})
    assert r.status_code == 200, r.text
    assert r.json()["warmup_started_on"] == riyadh_today().isoformat() and r.json()["cap_today"] == 15
    with read_session() as s:
        a = s.scalar(select(WaAccount))
        assert a.warmup_started_on == riyadh_today()
        assert load_policy(s).steady_cap == 50
