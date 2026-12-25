# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""Opt-out classification and the suspected opt-out hold, the same
effects for API/AI opt-outs, LID/phone blocklist sync, unknown accounts and messages typed on
the phone."""

from __future__ import annotations

import time
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.time import now_utc
from app.db.session import read_session, write_session
from app.models import (
    AiSuggestion,
    AuditLog,
    Blocklist,
    Campaign,
    CampaignRecipient,
    Contact,
    Conversation,
    Enrollment,
    Message,
    Notification,
    ScheduledSend,
    Sequence,
)
from app.wa.service import SUSPECTED_OPT_OUT, detect_opt_out, is_blocked, match_opt_out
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
from tests.test_gateway_webhook import KEYWORDS, inbound

PHRASES = [
    "أوقفوا الرسائل",
    "أوقف الرسائل",
    "لا أرغب بالتواصل",
    "لا أرغب في التواصل",
    "لا أريد رسائل",
    "إزالة من القائمة",
    "الإزالة من القائمة",
    "إلغاء الاشتراك",
    "احذفوا رقمي",
    "إزالة رقمي",
    "unsubscribe",
    "remove me",
    "stop messaging",
]


# ---- classification ---------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "text",
    [
        "توقف",
        "STOP",
        "توقف من فضلك",
        "stop please",
        "الرجاء الإزالة من القائمة",
        "أوقفوا الرسائل",
        "لا أرغب بالتواصل",
        "لا أرغب في التواصل معكم، شكراً",
        "الرجاء الإزالة.",
        "Please remove me from your list",
    ],
)
def test_unambiguous_opt_outs_are_automatic(text: str) -> None:
    match = match_opt_out(text, KEYWORDS, PHRASES)
    assert match is not None and match.certain, (text, match)
    assert detect_opt_out(text, KEYWORDS, PHRASES) is not None


@pytest.mark.parametrize(
    "text",
    [
        "ممكن إلغاء الاجتماع وتأجيله؟",
        "لا أرغب حالياً، تواصلوا بعد شهرين",
        "please don't stop sending",
        "إلغاء الطلب الأخير فقط",
        "إلغاء الطلب",
        "هل يمكن إلغاء الاشتراك في أي وقت؟",
        "لا أرغب في التواصل الآن",
        "ما سياسة الإلغاء؟",
        "توقف؟",
    ],
)
def test_ambiguous_keyword_hits_are_only_suspected(text: str) -> None:
    match = match_opt_out(text, KEYWORDS, PHRASES)
    assert match is not None and not match.certain, (text, match)
    assert detect_opt_out(text, KEYWORDS, PHRASES) is None


@pytest.mark.parametrize("text", ["مهتم، أرسلوا التفاصيل والأسعار", "stopwatch", "أوقات الدوام؟", "", None])
def test_normal_messages_do_not_match(text: str | None) -> None:
    assert match_opt_out(text, KEYWORDS, PHRASES) is None


# ---- the suspected opt-out hold ---------------------------------------------------------------------------
def _setup_hold(admin: TestClient, fake_gateway: FakeGatewayClient) -> dict[str, Any]:
    """Two scheduled recipients; the first also has an active enrollment with a waiting step."""

    acc = connected_account()
    people = [person(admin, f"شركة {i}", f"055123460{i}", full_name=f"م. خالد {i}") for i in (1, 2)]
    cid = launch_campaign(admin, acc, people, next_business_day(10))
    rows = sends(cid)
    with read_session() as s:
        first = s.get(CampaignRecipient, rows[0].recipient_id)
        p = next(x for x in people if x["company_id"] == first.company_id)
        other = next(x for x in people if x is not p)
    with write_session() as s:
        seq = Sequence(name="متابعة")
        s.add(seq)
        s.flush()
        e = Enrollment(
            sequence_id=seq.id,
            company_id=p["company_id"],
            contact_id=p["contact_id"],
            contact_channel_id=p["channel_id"],
            state="active",
            next_run_at=now_utc() + timedelta(days=3),
        )
        s.add(e)
        s.flush()
        step_send = ScheduledSend(
            enrollment_id=e.id, wa_account_id=acc, send_at=now_utc() + timedelta(days=2), status="scheduled"
        )
        s.add(step_send)
        s.flush()
        ids = {"enrollment": e.id, "step_send": step_send.id}
    return {
        "acc": acc,
        "cid": cid,
        "p": p,
        "other": other,
        "send": rows[0].id,
        "other_send": rows[1].id,
        "recipient": rows[0].recipient_id,
        **ids,
    }


def test_suspected_opt_out_holds_everything_and_needs_attention(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    ctx = _setup_hold(admin, fake_gateway)
    text = "لا أرغب حالياً، تواصلوا بعد شهرين"
    out = inbound(admin, ctx["acc"], ctx["p"]["jid"], text)
    assert out["suspected_opt_out"] is True and out["opted_out"] is False
    conv_id = out["conversation_id"]
    with read_session() as s:
        assert s.scalar(select(Blocklist)) is None
        assert s.get(Contact, ctx["p"]["contact_id"]).consent_status != "opted_out"
        conv = s.get(Conversation, conv_id)
        assert conv.state == "replied" and conv.ai_intent_latest == SUSPECTED_OPT_OUT
        held = s.get(ScheduledSend, ctx["send"])
        assert held.status == "held" and held.last_error == "suspected_opt_out"
        assert s.get(ScheduledSend, ctx["step_send"]).status == "held"
        r = s.get(CampaignRecipient, ctx["recipient"])
        assert r.status == "scheduled" and r.preflight_json["hold"]["reason"] == "suspected_opt_out"
        e = s.get(Enrollment, ctx["enrollment"])
        assert e.state == "paused" and e.stop_reason == "suspected_opt_out"
        assert s.get(ScheduledSend, ctx["other_send"]).status == "scheduled"
        notes = list(s.scalars(select(Notification).where(Notification.kind == "inbox.opt_out_suspected")))
        assert (
            notes
            and notes[0].title == "طلب إلغاء محتمل"
            and text in notes[0].body
            and "«لا أرغب»" in notes[0].body
        )
        assert s.scalar(select(Notification).where(Notification.kind == "inbox.reply")) is None
        msg = s.get(Message, out["message_id"])
        assert msg.raw_json["opt_out"] == {"keyword": "لا أرغب", "certain": False, "rule": "keyword"}
    item = admin.get("/api/conversations", params={"intent": SUSPECTED_OPT_OUT}).json()["items"]
    assert [i["id"] for i in item] == [conv_id] and item[0]["needs_attention"] is True
    detail = admin.get(f"/api/conversations/{conv_id}").json()
    assert detail["hold"] == {
        "suspected_opt_out": True,
        "keyword": "لا أرغب",
        "rule": "keyword",
        "message_id": out["message_id"],
        "text": text,
        "held_sends": 2,
    }
    # the dispatcher never picks a held row, and the campaign does not complete around it
    t = max(ss.send_at for ss in sends(ctx["cid"])) + timedelta(seconds=1)
    tick(t)
    tick(t + timedelta(minutes=5))
    assert [x["jid"] for x in fake_gateway.sent] == [ctx["other"]["jid"]]
    assert admin.get(f"/api/campaigns/{ctx['cid']}").json()["status"] == "running"
    monitor = admin.get(f"/api/campaigns/{ctx['cid']}/monitor").json()
    assert [n["status"] for n in monitor["next_sends"]] == ["held"]


def test_confirming_a_suspected_opt_out_blocklists_with_keyword_and_message(
    admin: TestClient, operator: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    ctx = _setup_hold(admin, fake_gateway)
    text = "لا أرغب حالياً، تواصلوا بعد شهرين"
    conv_id = inbound(admin, ctx["acc"], ctx["p"]["jid"], text)["conversation_id"]
    r = operator.post(f"/api/conversations/{conv_id}/opt-out", json={"confirm": False})
    assert r.status_code == 422 and r.json()["error"]["code"] == "confirm_required"
    r = operator.post(f"/api/conversations/{conv_id}/opt-out", json={"confirm": True})
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "opted_out" and r.json()["needs_attention"] is False
    with read_session() as s:
        rows = list(s.scalars(select(Blocklist)))
        assert rows and all("«لا أرغب»" in b.reason and text in b.reason for b in rows)
        assert s.get(Contact, ctx["p"]["contact_id"]).consent_status == "opted_out"
        assert s.get(ScheduledSend, ctx["send"]).status == "cancelled"
        assert s.get(ScheduledSend, ctx["step_send"]).status == "cancelled"
        r = s.get(CampaignRecipient, ctx["recipient"])
        assert r.status == "opted_out" and "hold" not in r.preflight_json
        e = s.get(Enrollment, ctx["enrollment"])
        assert e.state == "stopped_reply" and e.stop_reason == "opt_out"
        assert s.scalar(select(AuditLog).where(AuditLog.action == "conversation.opt_out")) is not None
    assert (
        err_code(operator.post(f"/api/conversations/{conv_id}/opt-out", json={"confirm": True}))
        == "opted_out"
    )


def test_release_hold_resolves_as_an_ordinary_reply(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    ctx = _setup_hold(admin, fake_gateway)
    conv_id = inbound(admin, ctx["acc"], ctx["p"]["jid"], "ممكن إلغاء الاجتماع وتأجيله؟")["conversation_id"]
    r = admin.post(f"/api/conversations/{conv_id}/release-hold")
    assert r.status_code == 200, r.text
    body = r.json()
    assert (
        body["cancelled"] == 2 and body["stopped"] == 1 and body["conversation"]["needs_attention"] is False
    )
    with read_session() as s:
        ss = s.get(ScheduledSend, ctx["send"])
        assert ss.status == "cancelled" and ss.last_error == "reply"
        r = s.get(CampaignRecipient, ctx["recipient"])
        assert r.status == "skipped" and "hold" not in r.preflight_json
        assert any(x["code"] == "replied" for x in r.preflight_json["reasons"])
        e = s.get(Enrollment, ctx["enrollment"])
        assert e.state == "stopped_reply" and e.stop_reason == "reply"
        assert s.scalar(select(Blocklist)) is None
        assert s.get(Conversation, conv_id).ai_intent_latest != SUSPECTED_OPT_OUT
    assert err_code(admin.post(f"/api/conversations/{conv_id}/release-hold")) == "no_hold"


def test_release_hold_with_resume_puts_sends_back(admin: TestClient, fake_gateway: FakeGatewayClient) -> None:
    ctx = _setup_hold(admin, fake_gateway)
    conv_id = inbound(admin, ctx["acc"], ctx["p"]["jid"], "إلغاء الطلب الأخير فقط")["conversation_id"]
    r = admin.post(f"/api/conversations/{conv_id}/release-hold", json={"resume": True})
    assert r.status_code == 200 and r.json()["released"] == 2 and r.json()["resumed_enrollments"] == 1
    with read_session() as s:
        assert s.get(ScheduledSend, ctx["send"]).status == "scheduled"
        assert s.get(ScheduledSend, ctx["step_send"]).status == "scheduled"
        assert s.get(Enrollment, ctx["enrollment"]).state == "active"
        assert "hold" not in s.get(CampaignRecipient, ctx["recipient"]).preflight_json


def test_accepting_an_ai_opt_out_suggestion_cancels_held_sends(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    ctx = _setup_hold(admin, fake_gateway)
    conv_id = inbound(admin, ctx["acc"], ctx["p"]["jid"], "لا أرغب حالياً، تواصلوا بعد شهرين")[
        "conversation_id"
    ]
    with write_session() as s:
        sug = AiSuggestion(
            kind="update",
            conversation_id=conv_id,
            company_id=ctx["p"]["company_id"],
            contact_id=ctx["p"]["contact_id"],
            payload_json={"opt_out": True, "intent": "opt_out", "summary": "طلب التوقف"},
            decision="pending",
        )
        s.add(sug)
        s.flush()
        sug_id = sug.id
    r = admin.post(f"/api/ai/suggestions/{sug_id}/accept", json={})
    assert r.status_code == 200, r.text
    with read_session() as s:
        assert s.get(ScheduledSend, ctx["send"]).status == "cancelled"
        assert s.get(ScheduledSend, ctx["step_send"]).status == "cancelled"
        assert s.get(CampaignRecipient, ctx["recipient"]).status == "opted_out"
        assert s.get(Enrollment, ctx["enrollment"]).stop_reason == "opt_out"
        conv = s.get(Conversation, conv_id)
        assert conv.state == "opted_out" and conv.ai_intent_latest == "opt_out"
        reasons = [b.reason for b in s.scalars(select(Blocklist))]
        assert reasons and any("لا أرغب حالياً" in x for x in reasons)


# ---- API opt-out paths have the webhook's effects ---------------------------------------------------
@pytest.mark.parametrize("path", ["contact_opt_out", "consent_patch", "blocklist"])
def test_api_opt_out_cancels_scheduled_sends_at_once(
    admin: TestClient, fake_gateway: FakeGatewayClient, path: str
) -> None:
    acc = connected_account()
    p = person(admin, "شركة الإلغاء", "0551234700")
    cid = launch_campaign(admin, acc, [p], next_business_day(10))
    with write_session() as s:
        seq = Sequence(name="ت")
        s.add(seq)
        s.flush()
        s.add(
            Enrollment(
                sequence_id=seq.id,
                company_id=p["company_id"],
                contact_id=p["contact_id"],
                contact_channel_id=p["channel_id"],
                state="active",
                next_run_at=now_utc() + timedelta(days=1),
            )
        )
    if path == "contact_opt_out":
        r = admin.post(f"/api/contacts/{p['contact_id']}/opt-out", json={"reason": "اتصال هاتفي"})
    elif path == "consent_patch":
        r = admin.patch(f"/api/contacts/{p['contact_id']}", json={"consent_status": "opted_out"})
    else:
        r = admin.post("/api/blocklist", json={"value": p["phone"], "reason": "طلب"})
    assert r.status_code in (200, 201), r.text
    ss = sends(cid)[0]
    assert ss.status == "cancelled" and ss.last_error == "opt_out"
    with read_session() as s:
        assert s.scalar(select(CampaignRecipient)).status == "opted_out"
        e = s.scalar(select(Enrollment))
        assert e.state == "stopped_reply" and e.stop_reason == "opt_out"
    out = tick(ss.send_at + timedelta(seconds=1))
    assert out["picked"] == 0 and out["completed"] == 1 and fake_gateway.sent == []
    with read_session() as s:
        assert s.get(Campaign, cid).status == "completed"


# ---- a LID-only opt-out protects the phone number once it is known ----------------------------------
def test_lid_only_opt_out_blocks_the_number_once_learnt(admin: TestClient) -> None:
    acc = connected_account()
    lid = "123456789012345@lid"
    first = inbound(admin, acc, lid, "توقف", lid=lid)
    assert first["opted_out"] is True
    phone_jid = "966551119999@s.whatsapp.net"
    with read_session() as s:
        assert is_blocked(s, None, lid) and not is_blocked(s, "+966551119999", None)
    # a later event reveals the phone number of the same LID chat
    inbound(admin, acc, phone_jid, "مرحبا", lid=lid)
    with read_session() as s:
        assert is_blocked(s, "+966551119999", None) and is_blocked(s, None, phone_jid)
        assert s.get(Conversation, first["conversation_id"]).wa_jid == phone_jid


def test_a_phone_block_covers_its_lid_too(admin: TestClient) -> None:
    acc = connected_account()
    assert admin.post("/api/blocklist", json={"value": "0551118888"}).status_code == 201
    inbound(admin, acc, "966551118888@s.whatsapp.net", "مرحبا", lid="999000111@lid")
    with read_session() as s:
        assert is_blocked(s, None, "999000111@lid")


# ---- unknown accounts, messages typed on the phone ---------------------------------------------------
def test_events_of_an_unknown_account_are_ignored(admin: TestClient) -> None:
    connected_account()
    payload = {
        "wa_message_id": "X-1",
        "jid": "966551234567@s.whatsapp.net",
        "text": "مرحبا",
        "timestamp": int(time.time()),
    }
    r = post_event(admin, "message.received", payload, "NOT-OURS")
    assert r.status_code == 200 and r.json() == {"ok": True, "ignored": "unknown_account"}
    with read_session() as s:
        assert s.scalar(select(Conversation)) is None and s.scalar(select(Message)) is None


def test_a_message_typed_on_the_phone_cancels_the_campaign_opener(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = connected_account()
    p = person(admin, "شركة الجوال", "0551234701")
    cid = launch_campaign(admin, acc, [p], next_business_day(10))
    payload = {
        "wa_message_id": "PHONE-1",
        "jid": p["jid"],
        "from_me": True,
        "text": "أهلاً، معك عبدالله من معمار",
        "timestamp": int(time.time()),
    }
    out = post_event(admin, "message.sent_elsewhere", payload, acc).json()
    ss = sends(cid)[0]
    assert ss.status == "cancelled" and ss.last_error == "contacted_elsewhere"
    with read_session() as s:
        r = s.scalar(select(CampaignRecipient))
        assert r.status == "skipped" and any(
            x["code"] == "contacted_elsewhere" for x in r.preflight_json["reasons"]
        )
        conv = s.get(Conversation, out["conversation_id"])
        assert conv.state == "awaiting_reply" and conv.awaiting_until is not None
        from app.campaigns.policy import last_send_at

        assert last_send_at(s, acc) is not None  # a phone message counts toward the account's min gap
    assert tick(ss.send_at + timedelta(seconds=1))["picked"] == 0 and fake_gateway.sent == []


def err_code(response: Any) -> str:
    return response.json()["error"]["code"]
