# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""gateway webhook -- signature, dedupe, inbound matching, opt-out, receipts, connection events."""

from __future__ import annotations

import time
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.ids import new_id
from app.core.time import now_utc
from app.db.session import read_session, write_session
from app.models import (
    Activity,
    Blocklist,
    Campaign,
    CampaignRecipient,
    Contact,
    ContactChannel,
    Conversation,
    Enrollment,
    Message,
    Notification,
    ScheduledSend,
    Sequence,
    WaAccount,
)
from app.wa import hooks
from app.wa.service import detect_opt_out
from app.wa.state import pending_statuses
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    person,
    post_event,
    sign,
    signed_event,
    wp4_settings,
)

KEYWORDS = ["توقف", "لا أرغب", "إلغاء", "ازالة", "إزالة", "stop", "unsubscribe"]


def inbound(client: TestClient, account_id: str | None, jid: str, text: str, **extra: Any) -> dict[str, Any]:
    payload = {
        "wa_message_id": extra.pop("wa_message_id", None) or f"IN-{new_id()}",
        "jid": jid,
        "from_me": False,
        "push_name": extra.pop("push_name", "عميل"),
        "timestamp": int(time.time()),
        "text": text,
        **extra,
    }
    r = post_event(client, "message.received", payload, account_id)
    assert r.status_code == 200, r.text
    return r.json()


def outbound_message(conv_id: str, wa_id: str, **fields: Any) -> str:
    with write_session() as s:
        m = Message(
            conversation_id=conv_id,
            direction="outbound",
            wa_message_id=wa_id,
            body=fields.pop("body", "مرحباً"),
            status=fields.pop("status", "sent"),
            occurred_at=fields.pop("occurred_at", now_utc() - timedelta(minutes=5)),
            **fields,
        )
        s.add(m)
        s.flush()
        return m.id


def status_event(client: TestClient, account_id: str, wa_id: str, status: str, **extra: Any) -> dict:
    payload = {
        "wa_message_id": wa_id,
        "status": status,
        "from_me": True,
        "timestamp": int(time.time()),
        **extra,
    }
    r = post_event(client, "message.status", payload, account_id)
    assert r.status_code == 200, r.text
    return r.json()


def notifications(kind: str) -> list[Notification]:
    with read_session() as s:
        return list(s.scalars(select(Notification).where(Notification.kind == kind)))


# ---- signature / dedupe --------------------------------------------------------------------------------
def test_signature_timestamp_and_event_dedupe(admin: TestClient) -> None:
    acc = connected_account()
    p = {
        "wa_message_id": "W1",
        "jid": "966551234567@s.whatsapp.net",
        "text": "مرحبا",
        "timestamp": int(time.time()),
    }
    body, headers = signed_event("wrong-secret", "message.received", p, acc)
    r = admin.post("/internal/wa/events", content=body, headers=headers)
    assert r.status_code == 401 and r.json()["error"]["code"] == "invalid_signature"
    r = post_event(admin, "message.received", p, acc, timestamp=time.time() - 3600)
    assert r.status_code == 401 and r.json()["error"]["code"] == "stale_event"
    r = admin.post(
        "/internal/wa/events", content=b"{}", headers={"X-Gateway-Timestamp": str(int(time.time()))}
    )
    assert r.status_code == 401
    r = post_event(admin, "message.received", p, acc, event_id="EVT-1")
    assert r.status_code == 200 and r.json()["ok"] and r.json()["conversation_id"]
    again = post_event(admin, "message.received", p, acc, event_id="EVT-1")
    assert again.status_code == 200 and again.json() == {"ok": True, "duplicate": True}
    replay = post_event(admin, "message.received", p, acc, event_id="EVT-2")  # same wa_message_id
    assert replay.status_code == 200 and replay.json()["duplicate"] is True
    assert post_event(admin, "something.new", {}, acc).json()["ignored"] == "something.new"
    secret = admin.app.state.secrets.webhook_secret
    raw = b"not json"
    ts = str(int(time.time()))
    bad = admin.post(
        "/internal/wa/events",
        content=raw,
        headers={"X-Gateway-Signature": sign(secret, raw, ts), "X-Gateway-Timestamp": ts},
    )
    assert bad.status_code == 400
    with read_session() as s:
        assert len(list(s.scalars(select(Message)))) == 1


# ---- inbound matching ------------------------------------------------------------------------------------
def test_inbound_known_jid_links_company_activity_and_notifies(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة الأفق", "0551234567")
    out = inbound(admin, acc, p["jid"], "مهتم، أرسلوا التفاصيل")
    with read_session() as s:
        conv = s.get(Conversation, out["conversation_id"])
        assert conv.company_id == p["company_id"] and conv.contact_id == p["contact_id"]
        assert conv.contact_channel_id == p["channel_id"] and conv.wa_account_id == acc
        assert conv.state == "replied" and conv.unread_count == 1 and conv.last_inbound_at
        msg = s.get(Message, out["message_id"])
        assert msg.direction == "inbound" and msg.status == "read" and msg.raw_json["push_name"] == "عميل"
        act = s.scalar(select(Activity).where(Activity.ref_id == msg.id))
        assert act.kind == "wa_message" and act.company_id == p["company_id"]
    assert [n.title for n in notifications("inbox.reply")] == ["رد جديد من م. خالد العتيبي (شركة الأفق)"]
    items = admin.get("/api/conversations", params={"q": "التفاصيل"}).json()["items"]
    assert [i["id"] for i in items] == [out["conversation_id"]]
    assert (
        items[0]["company_name"] == "شركة الأفق"
        and items[0]["last_message"]["body"] == "مهتم، أرسلوا التفاصيل"
    )


def test_inbound_phone_fallback_strips_device_and_learns_jid(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة البناء", "0551112233", verified=None)
    out = inbound(admin, acc, "966551112233:12@s.whatsapp.net", "السلام عليكم")
    with read_session() as s:
        conv = s.get(Conversation, out["conversation_id"])
        assert conv.contact_id == p["contact_id"] and conv.wa_jid == "966551112233@s.whatsapp.net"
        ch = s.get(ContactChannel, p["channel_id"])
        assert ch.wa_jid == "966551112233@s.whatsapp.net" and ch.wa_exists is True


def test_inbound_lid_matches_the_channel(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة الريان", "0559998877", verified=None)
    with write_session() as s:
        s.get(ContactChannel, p["channel_id"]).wa_jid = "123456789012345@lid"
    out = inbound(admin, acc, "123456789012345@lid", "مرحبا", lid="123456789012345@lid")
    with read_session() as s:
        assert s.get(Conversation, out["conversation_id"]).contact_id == p["contact_id"]
    # a phone JID unknown to the CRM, but its LID is: still matched through payload.lid
    q = person(admin, "شركة الواحة", "0557776655", verified=None)
    with write_session() as s:
        s.get(ContactChannel, q["channel_id"]).wa_jid = "999888777@lid"
    out = inbound(admin, acc, "966511110000@s.whatsapp.net", "مرحبا", lid="999888777@lid")
    with read_session() as s:
        assert s.get(Conversation, out["conversation_id"]).contact_id == q["contact_id"]


def test_unknown_number_lane(admin: TestClient) -> None:
    acc = connected_account()
    out = inbound(admin, acc, "966512345678@s.whatsapp.net", "من معي؟", push_name="سعد")
    lane = admin.get("/api/conversations/unknown").json()
    assert lane["total"] == 1
    item = lane["items"][0]
    assert item["id"] == out["conversation_id"] and item["is_unknown"] and item["push_name"] == "سعد"
    assert item["phone"] == "+966512345678" and item["company_id"] is None
    with read_session() as s:
        assert s.scalar(select(Activity).where(Activity.ref_id == out["message_id"])) is None
    assert notifications("inbox.reply")[0].title == "رد جديد من سعد"


# ---- opt-out ---------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "text",
    [
        "توقف",
        "توقّف!",
        "  ـتـوقف ",
        "إلغاء",
        "الغاء",
        "ازالة",
        "إزالة رقمي من فضلكم",
        "STOP",
        "Unsubscribe please",
        "لا أرغب",
        "لا ارغب بالتواصل، شكراً",
        "الرجاء الإزالة.",
    ],
)
def test_opt_out_keywords_match_arabic_variants(text: str) -> None:
    # automatic (certain) forms only (more cases in tests/test_optout.py): «إزالة رقمي من
    # فضلكم» matches the explicit phrase «إزالة رقمي», «الرجاء الإزالة.» the short form once the article goes
    assert detect_opt_out(text, KEYWORDS) is not None


@pytest.mark.parametrize(
    "text",
    [
        "مهتم، أرسلوا التفاصيل والأسعار",
        "هل يمكن إلغاء الاشتراك في أي وقت بعد السنة الأولى من العقد أم يوجد التزام؟",
        "stopwatch",
        "",
        None,
    ],
)
def test_opt_out_keywords_do_not_match_normal_messages(text: str | None) -> None:
    assert detect_opt_out(text, KEYWORDS) is None


def test_opt_out_message_blocklists_and_stops_everything(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة الصفا", "0553334444")
    with write_session() as s:
        seq = Sequence(name="متابعة")
        s.add(seq)
        s.flush()
        s.add(
            Enrollment(
                sequence_id=seq.id,
                company_id=p["company_id"],
                contact_id=p["contact_id"],
                contact_channel_id=p["channel_id"],
                state="active",
                next_run_at=now_utc() + timedelta(days=3),
            )
        )
    out = inbound(admin, acc, p["jid"], "توقّف!")
    assert out["opted_out"] is True
    with read_session() as s:
        row = s.scalar(select(Blocklist))
        assert (
            row.value_e164 == "+966553334444" and row.wa_jid == p["jid"] and row.source == "opt_out_keyword"
        )
        contact = s.get(Contact, p["contact_id"])
        assert contact.consent_status == "opted_out" and contact.opted_out_at
        assert s.get(Conversation, out["conversation_id"]).state == "opted_out"
        e = s.scalar(select(Enrollment))
        assert e.state == "stopped_reply" and e.stop_reason == "opt_out"
    assert notifications("inbox.opt_out")[0].title == "طلب إلغاء الاشتراك"
    assert notifications("inbox.reply") == []
    conv_id = out["conversation_id"]
    r = admin.post(f"/api/conversations/{conv_id}/messages", json={"text": "مرحباً"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "opted_out"


def test_reply_cancels_scheduled_sends_and_marks_recipients(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة النخبة", "0552223333")
    q = person(admin, "شركة أخرى", "0552224444")
    with write_session() as s:
        old = Campaign(name="سابقة", status="running", seed=1, wa_account_ids_json=[acc])
        s.add(old)
        s.flush()
        conv = Conversation(
            wa_account_id=acc,
            wa_jid=p["jid"],
            company_id=p["company_id"],
            contact_id=p["contact_id"],
            contact_channel_id=p["channel_id"],
            state="awaiting_reply",
        )
        s.add(conv)
        s.flush()
        sent_msg = Message(
            conversation_id=conv.id,
            direction="outbound",
            wa_message_id="OUT-1",
            body="مرحبا",
            status="read",
            occurred_at=now_utc() - timedelta(hours=1),
            campaign_id=old.id,
        )
        s.add(sent_msg)
        s.flush()
        s.add(
            CampaignRecipient(
                campaign_id=old.id,
                company_id=p["company_id"],
                contact_id=p["contact_id"],
                contact_channel_id=p["channel_id"],
                status="read",
                message_id=sent_msg.id,
            )
        )
        new = Campaign(name="جديدة", status="running", seed=2, wa_account_ids_json=[acc])
        s.add(new)
        s.flush()
        waiting = CampaignRecipient(
            campaign_id=new.id,
            company_id=p["company_id"],
            contact_id=p["contact_id"],
            contact_channel_id=p["channel_id"],
            status="scheduled",
        )
        other = CampaignRecipient(
            campaign_id=new.id,
            company_id=q["company_id"],
            contact_id=q["contact_id"],
            contact_channel_id=q["channel_id"],
            status="scheduled",
        )
        s.add_all([waiting, other])
        s.flush()
        s.add_all(
            [
                ScheduledSend(
                    recipient_id=waiting.id,
                    wa_account_id=acc,
                    send_at=now_utc() + timedelta(hours=2),
                    status="scheduled",
                ),
                ScheduledSend(
                    recipient_id=other.id,
                    wa_account_id=acc,
                    send_at=now_utc() + timedelta(hours=3),
                    status="scheduled",
                ),
            ]
        )
        ids = (waiting.id, other.id)
    inbound(admin, acc, p["jid"], "نعم مهتمون")
    with read_session() as s:
        by_recipient = {ss.recipient_id: ss for ss in s.scalars(select(ScheduledSend))}
        assert by_recipient[ids[0]].status == "cancelled" and by_recipient[ids[1]].status == "scheduled"
        assert s.get(CampaignRecipient, ids[0]).status == "skipped"
        replied = s.scalar(select(CampaignRecipient).where(CampaignRecipient.message_id.is_not(None)))
        assert replied.status == "replied"


# ---- receipts --------------------------------------------------------------------------------------------
def test_status_is_monotonic_mirrors_recipient_and_read_sets_awaiting_until(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة القمة", "0554445555")
    with write_session() as s:
        conv = Conversation(
            wa_account_id=acc,
            wa_jid=p["jid"],
            company_id=p["company_id"],
            contact_id=p["contact_id"],
            state="awaiting_reply",
        )
        c = Campaign(name="ح", status="running", seed=3)
        s.add_all([conv, c])
        s.flush()
        conv_id, campaign_id = conv.id, c.id
    msg_id = outbound_message(conv_id, "OUT-77", campaign_id=campaign_id)
    with write_session() as s:
        s.add(
            CampaignRecipient(
                campaign_id=campaign_id, company_id=p["company_id"], status="sent", message_id=msg_id
            )
        )
    assert status_event(admin, acc, "OUT-77", "delivered")["applied"] is True
    read_at = time.time()
    assert status_event(admin, acc, "OUT-77", "read", timestamp=int(read_at))["applied"] is True
    assert status_event(admin, acc, "OUT-77", "delivered")["applied"] is False
    assert status_event(admin, acc, "OUT-77", "failed", error="x")["applied"] is False
    with read_session() as s:
        m = s.get(Message, msg_id)
        assert m.status == "read" and m.error is None
        assert s.scalar(select(CampaignRecipient)).status == "read"
        conv = s.get(Conversation, conv_id)
        expected = m.status_at + timedelta(days=3)
        assert abs((conv.awaiting_until - expected).total_seconds()) < 2


def test_status_before_the_message_is_stored_is_applied_later(admin: TestClient) -> None:
    acc = connected_account()
    assert (
        status_event(admin, acc, "EARLY-1", "delivered", jid="966550001111@s.whatsapp.net")["pending"] is True
    )
    from app.wa.sending import record_outbound
    from app.wa.status import apply_pending

    with write_session() as s:
        msg, _ = record_outbound(
            s,
            account_id=acc,
            jid="966550001111@s.whatsapp.net",
            text="مرحبا",
            wa_message_id="EARLY-1",
            status="sent",
            sent_at=now_utc(),
        )
        assert apply_pending(s, msg) == 1
        assert msg.status == "delivered"
    assert pending_statuses.pop("EARLY-1") == []


def test_send_timeout_message_is_settled_by_a_later_receipt(admin: TestClient) -> None:
    acc = connected_account()
    with write_session() as s:
        conv = Conversation(wa_account_id=acc, wa_jid="966550002222@s.whatsapp.net", state="awaiting_reply")
        s.add(conv)
        s.flush()
        conv_id = conv.id
    msg_id = outbound_message(conv_id, None, status="queued", raw_json={"unknown_delivery": True})
    out = status_event(admin, acc, "LATE-1", "sent", jid="966550002222@s.whatsapp.net")
    assert out["message_id"] == msg_id
    with read_session() as s:
        m = s.get(Message, msg_id)
        assert m.wa_message_id == "LATE-1" and m.status == "sent" and m.raw_json["unknown_delivery"] is False


def test_failed_receipts_pause_the_running_campaign_after_three(admin: TestClient) -> None:
    acc = connected_account()
    with write_session() as s:
        conv = Conversation(wa_account_id=acc, wa_jid="966550003333@s.whatsapp.net", state="awaiting_reply")
        c = Campaign(name="حملة الفشل", status="running", seed=4, wa_account_ids_json=[acc])
        s.add_all([conv, c])
        s.flush()
        conv_id, campaign_id = conv.id, c.id
    for i in range(3):
        outbound_message(conv_id, f"F-{i}", campaign_id=campaign_id)
    status_event(admin, acc, "F-0", "failed", error="fake-failure")
    status_event(admin, acc, "F-1", "failed", error="fake-failure")
    with read_session() as s:
        assert s.get(Campaign, campaign_id).status == "running"
    status_event(admin, acc, "F-2", "failed", error="fake-failure")
    with read_session() as s:
        c = s.get(Campaign, campaign_id)
        assert c.status == "paused" and c.stats_json["pause_reason"] == "consecutive_failures"
        assert c.stats_json["consecutive_failures"] == 3
    assert notifications("campaign.paused")[0].title == "توقفت الحملة مؤقتاً: حملة الفشل"


# ---- connection, reactions, contacts, calls, hooks -----------------------------------------------------
def test_connection_updates_status_notifies_and_pauses(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    acc = admin.post("/api/wa/accounts", json={"label": "الرقم الأول"}).json()["id"]
    with write_session() as s:
        s.add(Campaign(name="جارية", status="running", seed=5, wa_account_ids_json=[acc]))
    post_event(admin, "connection.update", {"state": "qr", "qr": "data:image/png;base64,AA"}, acc)
    assert admin.get(f"/api/wa/accounts/{acc}").json()["status"] == "qr"
    assert notifications("wa.connected") == []
    post_event(admin, "connection.update", {"state": "connected", "phone": "+966511112222", "name": "x"}, acc)
    body = admin.get(f"/api/wa/accounts/{acc}").json()
    assert (
        body["status"] == "connected" and body["phone_e164"] == "+966511112222" and body["last_connected_at"]
    )
    assert len(notifications("wa.connected")) == 1
    post_event(admin, "connection.update", {"state": "connecting", "reason": "connection_lost"}, acc)
    with read_session() as s:
        assert s.scalar(select(Campaign)).status == "running"  # a reconnect does not pause
    post_event(admin, "connection.update", {"state": "logged_out", "reason": "logged_out"}, acc)
    with read_session() as s:
        c = s.scalar(select(Campaign))
        assert c.status == "paused" and c.stats_json["pause_reason"] == "logged_out"
        assert s.get(WaAccount, acc).status == "logged_out"
    assert len(notifications("wa.logged_out")) == 1 and len(notifications("campaign.paused")) == 1
    assert post_event(admin, "connection.update", {"state": "connected"}, "NOPE").json()["ignored"]


def test_reaction_contact_update_and_call(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة المدار", "0556667777")
    conv_id = inbound(admin, acc, p["jid"], "أهلاً")["conversation_id"]
    outbound_message(conv_id, "OUT-R")
    r = post_event(
        admin,
        "message.reaction",
        {
            "wa_message_id": "RX",
            "jid": p["jid"],
            "from_me": False,
            "target_wa_message_id": "OUT-R",
            "emoji": "👍",
            "removed": False,
            "timestamp": int(time.time()),
        },
        acc,
    )
    assert r.json()["message_id"]
    post_event(
        admin,
        "contact.update",
        {"jid": p["jid"], "name": None, "notify": "Khalid", "verified_name": "شركة المدار"},
        acc,
    )
    post_event(
        admin,
        "call.received",
        {"jid": p["jid"], "call_id": "C1", "is_video": False, "timestamp": int(time.time())},
        acc,
    )
    unknown = inbound(admin, acc, "966519998888@s.whatsapp.net", "مرحبا", push_name="قديم")
    post_event(admin, "contact.update", {"jid": "966519998888@s.whatsapp.net", "notify": "جديد"}, acc)
    with read_session() as s:
        m = s.scalar(select(Message).where(Message.wa_message_id == "OUT-R"))
        assert m.raw_json["reactions"][0]["emoji"] == "👍"
        assert s.get(ContactChannel, p["channel_id"]).wa_business_name == "شركة المدار"
        calls = list(s.scalars(select(Activity).where(Activity.kind == "call")))
        assert len(calls) == 1 and calls[0].company_id == p["company_id"]
        assert s.get(Conversation, unknown["conversation_id"]).ai_summary == "جديد"


def test_inbound_hooks_run_in_the_transaction_and_failures_are_isolated(admin: TestClient) -> None:
    acc = connected_account()
    seen: list[tuple[str, str]] = []

    async def good(session: Any, conversation: Conversation, message: Message) -> None:
        seen.append((conversation.id, message.body))
        conversation.ai_intent_latest = "interested"

    async def bad(session: Any, conversation: Conversation, message: Message) -> None:
        conversation.ai_summary = "should be rolled back"
        raise RuntimeError("boom")

    hooks.register_inbound_hook(bad)
    hooks.register_inbound_hook(good)
    out = inbound(admin, acc, "966518887777@s.whatsapp.net", "سؤال عن الأسعار", push_name="ضيف")
    assert seen == [(out["conversation_id"], "سؤال عن الأسعار")]
    with read_session() as s:
        conv = s.get(Conversation, out["conversation_id"])
        assert conv.ai_intent_latest == "interested" and conv.ai_summary == "ضيف"
        assert s.get(Message, out["message_id"]) is not None


def test_sent_elsewhere_is_stored_as_outbound(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة الهاتف", "0558889999")
    r = post_event(
        admin,
        "message.sent_elsewhere",
        {
            "wa_message_id": "PHONE-1",
            "jid": p["jid"],
            "from_me": True,
            "text": "أرسلت من الجوال",
            "timestamp": int(time.time()),
        },
        acc,
    )
    with read_session() as s:
        m = s.get(Message, r.json()["message_id"])
        assert m.direction == "outbound" and m.status == "sent"
        conv = s.get(Conversation, m.conversation_id)
        assert conv.state == "awaiting_reply" and conv.unread_count == 0 and conv.last_outbound_at
