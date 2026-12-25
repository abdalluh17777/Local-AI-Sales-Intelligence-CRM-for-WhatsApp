# ruff: noqa: F811
# (pytest fixtures imported from tests.fixtures.gateway are re-bound as test parameters)
"""accounts, verification, inbox, blocklist, Today, sequences API and the gateway client."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.time import now_utc
from app.db.session import read_session, write_session
from app.models import Activity, ContactChannel, Conversation, Message, ScheduledSend, WaAccount
from app.wa.gateway import (
    GatewayClient,
    GatewayError,
    GatewayNotConnected,
    GatewaySendTimeout,
    GatewayUnavailable,
)
from tests.conftest import err
from tests.fixtures.gateway import (  # noqa: F401  (fixtures)
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    person,
    post_event,
    wp4_settings,
)


def inbound(client: TestClient, acc: str, jid: str, text: str, **kw: Any) -> dict[str, Any]:
    payload = {
        "wa_message_id": kw.pop("wa_message_id", f"IN-{uuid.uuid4().hex}"),
        "jid": jid,
        "from_me": False,
        "push_name": kw.pop("push_name", "عميل"),
        "timestamp": int(time.time()),
        "text": text,
        **kw,
    }
    r = post_event(client, "message.received", payload, acc)
    assert r.status_code == 200, r.text
    return r.json()


# ---- accounts --------------------------------------------------------------------------------------------
def test_accounts_lifecycle(admin: TestClient, operator: TestClient, fake_gateway: FakeGatewayClient) -> None:
    assert operator.post("/api/wa/accounts", json={"label": "x"}).status_code == 403
    first = admin.post("/api/wa/accounts", json={"label": "الرقم الأول"}).json()
    assert first["is_default"] and first["status"] == "disconnected" and first["warnings"] == []
    assert first["warmup_started_on"] and first["cap_today"] == 15 and first["sends_today"] == 0
    assert fake_gateway.called("create_account") == [("الرقم الأول", first["id"])]
    fake_gateway.unavailable = True
    second = admin.post("/api/wa/accounts", json={"label": "الرقم الثاني", "daily_cap": 20}).json()
    assert (
        second["warnings"] == ["gateway_unavailable"]
        and not second["is_default"]
        and second["cap_today"] == 20
    )
    assert err(operator.post(f"/api/wa/accounts/{first['id']}/connect", json={})) == "gateway_unavailable"
    fake_gateway.unavailable = False
    r = admin.patch(f"/api/wa/accounts/{second['id']}", json={"is_default": True, "daily_cap": None})
    assert r.json()["is_default"] and r.json()["daily_cap"] is None
    assert [a["is_default"] for a in admin.get("/api/wa/accounts").json()] == [True, False]
    r = operator.post(f"/api/wa/accounts/{first['id']}/connect", json={})
    assert r.status_code == 200 and r.json() == {"status": "qr", "pairing_code": None}
    r = operator.post(
        f"/api/wa/accounts/{first['id']}/connect", json={"method": "pairing", "phone": "0551234567"}
    )
    assert r.json()["pairing_code"] == "FAKE-2026"
    assert fake_gateway.called("connect")[-1] == (first["id"], "pairing", "+966551234567")
    assert operator.get(f"/api/wa/accounts/{first['id']}/qr").json()["qr"].startswith("data:image/png")
    assert operator.post(f"/api/wa/accounts/{first['id']}/pair", json={"phone": "0551234567"}).json() == {
        "code": "FAKE-2026"
    }
    fake_gateway.status_by_account[first["id"]] = "connected"
    st = operator.get(f"/api/wa/accounts/{first['id']}/status").json()
    assert st["reachable"] and st["live"]["status"] == "connected" and st["account"]["status"] == "connected"
    r = admin.delete(f"/api/wa/accounts/{first['id']}")
    assert r.status_code == 409 and err(r) == "wa_account_busy"
    assert err(operator.post(f"/api/wa/accounts/{first['id']}/logout")) == "forbidden"  # admin only
    assert err(operator.post(f"/api/wa/accounts/{first['id']}/disconnect")) == "forbidden"
    assert admin.post(f"/api/wa/accounts/{first['id']}/logout").json()["status"] == "disconnected"
    inbound(admin, first["id"], "966500000111@s.whatsapp.net", "مرحبا")
    r = admin.delete(f"/api/wa/accounts/{first['id']}")
    assert r.status_code == 409 and err(r) == "has_conversations"
    assert operator.delete(f"/api/wa/accounts/{second['id']}").status_code == 403
    assert admin.delete(f"/api/wa/accounts/{second['id']}").status_code == 204
    assert fake_gateway.called("delete_account") == [(second["id"],)]
    assert [a["id"] for a in admin.get("/api/wa/accounts").json()] == [first["id"]]
    assert admin.get("/api/wa/accounts").json()[0]["is_default"]  # the remaining one became default
    assert err(admin.post("/api/wa/accounts/NOPE/connect", json={})) == "not_found"


def test_verify_single_and_bulk(admin: TestClient, fake_gateway: FakeGatewayClient) -> None:
    mobile = person(admin, "شركة التحقق", "0551231231", verified=None)
    absent = person(admin, "شركة غائبة", "0551231230", verified=None)
    company = admin.post("/api/companies", json={"name": "ثابت"}).json()
    landline = admin.post(
        "/api/contacts",
        json={"full_name": "ث", "company_id": company["id"], "channels": [{"value_raw": "0112345678"}]},
    ).json()
    land_ch = landline["channels"][0]["id"]
    r = admin.post(f"/api/contacts/{mobile['contact_id']}/channels/{mobile['channel_id']}/verify")
    assert r.status_code == 409 and err(r) == "wa_not_connected"
    acc = connected_account()
    r = admin.post(f"/api/contacts/{landline['id']}/channels/{land_ch}/verify")
    # a landline can be on WhatsApp Business: it is checked like a mobile (test_wa_unified_numbers)
    assert r.status_code == 200 and r.json()["exists"] is True
    fake_gateway.business_names["966551231231@s.whatsapp.net"] = "مؤسسة التحقق"
    r = admin.post(f"/api/contacts/{mobile['contact_id']}/channels/{mobile['channel_id']}/verify")
    assert r.status_code == 200, r.text
    assert r.json() == {
        "channel_id": mobile["channel_id"],
        "contact_id": mobile["contact_id"],
        "phone": "+966551231231",
        "exists": True,
        "jid": "966551231231@s.whatsapp.net",
        "business_name": "مؤسسة التحقق",
        "error": None,
    }
    with read_session() as s:
        ch = s.get(ContactChannel, mobile["channel_id"])
        assert ch.wa_exists and ch.wa_jid == "966551231231@s.whatsapp.net" and ch.wa_checked_at
        assert ch.wa_business_name == "مؤسسة التحقق"
    assert (
        admin.get("/api/search", params={"q": "مؤسسة التحقق", "kinds": "contacts"}).json()["contacts"][0][
            "id"
        ]
        == mobile["contact_id"]
    )
    r = admin.post(
        "/api/wa/check", json={"channel_ids": [absent["channel_id"], land_ch, "NOPE"], "account_id": acc}
    )
    body = r.json()
    assert (body["checked"], body["exists"], body["not_exists"], body["errors"]) == (2, 1, 1, 1)
    errors = {x["channel_id"]: x["error"] for x in body["results"]}
    assert errors == {absent["channel_id"]: None, land_ch: None, "NOPE": "not_found"}
    with read_session() as s:
        assert s.get(ContactChannel, absent["channel_id"]).wa_exists is False
    assert fake_gateway.called("check")[-1] == (acc, ("+966551231230", "+966112345678"))


# ---- conversations ----------------------------------------------------------------------------------------
def _closed_hours() -> dict[str, Any]:
    hour = datetime.now(ZoneInfo("Asia/Riyadh")).hour
    start, end = ("13:00", "14:00") if hour < 12 or hour >= 15 else ("01:00", "02:00")
    return {"days": [0, 1, 2, 3, 4, 5, 6], "start": start, "end": end, "timezone": "Asia/Riyadh"}


def test_conversation_list_filters_and_detail_pagination(admin: TestClient, operator: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة المحادثة", "0556660001")
    conv_id = inbound(admin, acc, p["jid"], "رسالة 0")["conversation_id"]
    for i in range(1, 5):
        inbound(admin, acc, p["jid"], f"رسالة {i}")
    other = inbound(admin, acc, "966556660099@s.whatsapp.net", "أنا رقم غير معروف")["conversation_id"]
    with write_session() as s:
        s.get(Conversation, other).ai_intent_latest = "wants_price"
    items = admin.get("/api/conversations").json()["items"]
    assert [i["id"] for i in items] == [other, conv_id]  # last activity first
    assert admin.get("/api/conversations", params={"unknown": 1}).json()["items"][0]["id"] == other
    assert admin.get("/api/conversations", params={"intent": "wants_price"}).json()["total"] == 1
    assert (
        admin.get("/api/conversations", params={"company_id": p["company_id"]}).json()["items"][0][
            "unread_count"
        ]
        == 5
    )
    assert admin.get("/api/conversations", params={"state": "engaged"}).json()["total"] == 0
    assert admin.get("/api/conversations", params={"state": "replied", "unread": 1}).json()["total"] == 2
    assert admin.get("/api/conversations", params={"q": "شركة المحادثة"}).json()["items"][0]["id"] == conv_id
    assert admin.get("/api/conversations", params={"q": "0556660099"}).json()["items"][0]["id"] == other
    page = admin.get(f"/api/conversations/{conv_id}", params={"limit": 2}).json()
    assert [m["body"] for m in page["messages"]] == ["رسالة 3", "رسالة 4"] and page["has_more"]
    assert page["company"]["name"] == "شركة المحادثة" and page["contact"]["full_name"] == "م. خالد العتيبي"
    older = admin.get(
        f"/api/conversations/{conv_id}", params={"limit": 2, "before": page["next_before"]}
    ).json()
    assert [m["body"] for m in older["messages"]] == ["رسالة 1", "رسالة 2"]
    last = admin.get(
        f"/api/conversations/{conv_id}", params={"limit": 2, "before": older["next_before"]}
    ).json()
    assert [m["body"] for m in last["messages"]] == ["رسالة 0"] and not last["has_more"]
    assert err(admin.get(f"/api/conversations/{conv_id}", params={"before": "BAD"})) == "invalid_cursor"
    me = operator.get("/api/auth/me").json()
    user_id = me.get("id") or me.get("user", {}).get("id")
    r = admin.post(f"/api/conversations/{conv_id}/assign", json={"user_id": user_id})
    assert r.json()["assigned_user_id"] == user_id
    assert operator.get("/api/conversations", params={"assigned_user_id": "me"}).json()["total"] == 1
    assert err(admin.post(f"/api/conversations/{conv_id}/assign", json={"user_id": "NOPE"})) == "invalid_user"
    assert (
        admin.post(f"/api/conversations/{conv_id}/state", json={"state": "closed"}).json()["state"]
        == "closed"
    )
    assert (
        admin.post(f"/api/conversations/{conv_id}/state", json={"state": "engaged"}).json()["state"]
        == "engaged"
    )


def test_manual_send_read_and_warnings(admin: TestClient, fake_gateway: FakeGatewayClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة الرد اليدوي", "0557770001")
    conv_id = inbound(admin, acc, p["jid"], "ما الأسعار؟", wa_message_id="Q-1")["conversation_id"]
    admin.put("/api/settings/business_hours", json={"value": _closed_hours()})
    r = admin.post(
        f"/api/conversations/{conv_id}/messages",
        json={"text": "الأسعار تبدأ من 1,250", "quoted_wa_message_id": "Q-1"},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["warnings"] == ["خارج ساعات العمل"]
    assert body["message"]["status"] == "sent" and body["message"]["direction"] == "outbound"
    assert body["message"]["quoted_wa_message_id"] == "Q-1" and body["message"]["sent_by_user_id"]
    sent = fake_gateway.sent[0]
    assert (
        sent["jid"] == p["jid"]
        and sent["text"] == "الأسعار تبدأ من 1,250"
        and 3000 <= sent["typing_ms"] <= 8000
    )
    assert sent["quoted"] == {"wa_message_id": "Q-1", "from_me": False, "text": "ما الأسعار؟"}
    with read_session() as s:
        conv = s.get(Conversation, conv_id)
        assert conv.state == "engaged" and conv.last_outbound_at and conv.awaiting_until
        m = s.get(Message, body["message"]["id"])
        assert s.scalar(select(Activity).where(Activity.ref_id == m.id)).actor_user_id == m.sent_by_user_id
    admin.put(
        "/api/settings/business_hours",
        json={"value": {"days": list(range(7)), "start": "00:00", "end": "23:59"}},
    )
    fake_gateway.send_errors = [GatewaySendTimeout()]
    r = admin.post(f"/api/conversations/{conv_id}/messages", json={"text": "هل وصلت؟"})
    assert (
        r.status_code == 201
        and r.json()["message"]["unknown_delivery"] is True
        and r.json()["message"]["status"] == "queued"
    )
    fake_gateway.send_errors = [GatewayNotConnected()]
    r = admin.post(f"/api/conversations/{conv_id}/messages", json={"text": "مرة أخرى"})
    assert r.status_code == 409 and err(r) == "wa_not_connected"
    assert err(admin.post(f"/api/conversations/{conv_id}/messages", json={"text": "  "})) == "validation"
    r = admin.post(f"/api/conversations/{conv_id}/read")
    assert r.json() == {"conversation_id": conv_id, "unread_count": 0, "warnings": []}
    assert fake_gateway.reads == [{"account_id": acc, "jid": p["jid"], "ids": ["Q-1"]}]


def test_attach_unknown_number_creates_contact_channel_and_backfills(admin: TestClient) -> None:
    acc = connected_account()
    company = admin.post("/api/companies", json={"name": "شركة الربط"}).json()
    conv_id = inbound(admin, acc, "966558880001@s.whatsapp.net", "السلام عليكم", push_name="فهد")[
        "conversation_id"
    ]
    r = admin.post(f"/api/conversations/{conv_id}/attach", json={"company_id": company["id"]})
    assert r.status_code == 200, r.text
    assert (
        r.json()["company_id"] == company["id"]
        and r.json()["contact_name"] == "فهد"
        and not r.json()["is_unknown"]
    )
    contact = admin.get(f"/api/contacts/{r.json()['contact_id']}").json()
    ch = contact["channels"][0]
    assert (
        ch["value_e164"] == "+966558880001"
        and ch["kind"] == "mobile"
        and ch["wa_jid"] == "966558880001@s.whatsapp.net"
    )
    with read_session() as s:
        acts = list(s.scalars(select(Activity).where(Activity.company_id == company["id"])))
        assert len(acts) == 1 and acts[0].kind == "wa_message"
    assert admin.get("/api/conversations/unknown").json()["total"] == 0
    # the next message from that number lands on the company directly
    out = inbound(admin, acc, "966558880001@s.whatsapp.net", "متى نبدأ؟")
    assert out["conversation_id"] == conv_id
    taken = person(admin, "شركة لديها الرقم", "0558880002")
    conv2 = inbound(admin, acc, "966558880003@s.whatsapp.net", "x")["conversation_id"]
    with write_session() as s:
        s.get(Conversation, conv2).wa_jid = taken["jid"]
        s.get(Conversation, conv2).company_id = None
        s.get(Conversation, conv2).contact_id = None
    r = admin.post(f"/api/conversations/{conv2}/attach", json={"company_id": company["id"]})
    assert r.status_code == 409 and err(r) == "duplicate_channel"
    assert r.json()["error"]["detail"]["contact_id"] == taken["contact_id"]


def test_blocklist_api(admin: TestClient, operator: TestClient) -> None:
    r = admin.post("/api/blocklist", json={"value": "٠٥٥١٢٣٤٥٦٧", "reason": "طلب هاتفي"})
    assert r.status_code == 201, r.text
    row = r.json()
    assert (
        row["value_e164"] == "+966551234567"
        and row["wa_jid"] == "966551234567@s.whatsapp.net"
        and row["source"] == "manual"
    )
    assert err(operator.post("/api/blocklist", json={"value": "+966551234567"})) == "already_blocked"
    assert err(operator.post("/api/blocklist", json={"value": "abc"})) == "invalid_phone"
    assert (
        operator.post("/api/blocklist", json={"value": "123456789@lid"}).json()["wa_jid"] == "123456789@lid"
    )
    assert admin.get("/api/blocklist", params={"q": "0551234567"}).json()["total"] == 1
    assert operator.delete(f"/api/blocklist/{row['id']}").status_code == 403
    assert admin.delete(f"/api/blocklist/{row['id']}").status_code == 204
    assert admin.get("/api/blocklist").json()["total"] == 1


def test_today_inbox(admin: TestClient) -> None:
    acc = connected_account()
    p = person(admin, "شركة اليوم", "0559990001")
    q = person(admin, "شركة الانتظار", "0559990002")
    with write_session() as s:
        conv = Conversation(
            wa_account_id=acc, wa_jid=q["jid"], company_id=q["company_id"], state="awaiting_reply"
        )
        s.add(conv)
        s.flush()
        s.add(
            Message(
                conversation_id=conv.id,
                direction="outbound",
                body="مرحبا",
                status="sent",
                occurred_at=now_utc() - timedelta(minutes=10),
                campaign_id=None,
            )
        )
        s.add(ScheduledSend(wa_account_id=acc, send_at=now_utc() + timedelta(minutes=1), status="scheduled"))
    with write_session() as s:
        conv2 = Conversation(
            wa_account_id=acc,
            wa_jid=p["jid"],
            company_id=p["company_id"],
            contact_id=p["contact_id"],
            state="awaiting_reply",
        )
        s.add(conv2)
        s.flush()
        s.add(
            Message(
                conversation_id=conv2.id,
                direction="outbound",
                body="أهلاً",
                status="read",
                occurred_at=now_utc() - timedelta(minutes=20),
            )
        )
    inbound(admin, acc, p["jid"], "مهتم")
    today = admin.get("/api/today/inbox").json()
    assert [c["company_name"] for c in today["replies_waiting"]] == ["شركة اليوم"]
    assert today["awaiting_count"] == 1 and today["reply_rate_7d"] == 0.5
    assert today["sent_today"] >= 1 and today["scheduled_today"] in (0, 1)


# ---- sequences --------------------------------------------------------------------------------------------
def test_sequences_crud_and_enroll_from_campaign(admin: TestClient) -> None:
    bad = admin.post(
        "/api/sequences", json={"name": "س", "steps": [{"delay_days": 1, "template_id": "NOPE"}]}
    )
    assert bad.status_code == 422 and err(bad) == "invalid_template"
    tpl = admin.post("/api/templates", json={"name": "ت", "body": "متابعة {{ company.name }}"}).json()
    seq = admin.post(
        "/api/sequences",
        json={
            "name": "متابعة",
            "steps": [{"delay_days": 3, "relative_to": "read", "template_id": tpl["id"]}],
        },
    ).json()
    assert seq["steps"][0]["delay_rule"] == "days_after_read" and seq["steps"][0]["template_name"] == "ت"
    acc = connected_account()
    p = person(admin, "شركة مسجلة", "0552220101")
    camp = admin.post(
        "/api/campaigns", json={"name": "م", "template_id": tpl["id"], "wa_account_ids": [acc]}
    ).json()
    admin.post(f"/api/campaigns/{camp['id']}/audience", json={"filter": {"company_ids": [p["company_id"]]}})
    from app.models import CampaignRecipient

    with write_session() as s:
        s.scalar(select(CampaignRecipient)).status = "read"
    r = admin.post(f"/api/sequences/{seq['id']}/enroll", json={"campaign_id": camp["id"]})
    assert r.json()["enrolled"] == 1
    again = admin.post(f"/api/sequences/{seq['id']}/enroll", json={"company_ids": [p["company_id"]]}).json()
    assert again["enrolled"] == 0 and again["skipped"] == [
        {"company_id": p["company_id"], "company_name": "شركة مسجلة", "reason": "already_enrolled"}
    ]
    enrollment = admin.get("/api/enrollments", params={"sequence_id": seq["id"], "state": "active"}).json()[
        "items"
    ][0]
    assert enrollment["company_name"] == "شركة مسجلة" and enrollment["steps_total"] == 1
    assert enrollment["next_run_at"] is not None  # nothing to wait for: no message was sent yet
    assert err(admin.delete(f"/api/sequences/{seq['id']}")) == "sequence_in_use"
    r = admin.patch(f"/api/sequences/{seq['id']}", json={"name": "متابعة 2", "is_active": False})
    assert r.json()["name"] == "متابعة 2" and r.json()["enrollment_counts"] == {"active": 1}
    assert admin.post(f"/api/enrollments/{enrollment['id']}/stop").json()["state"] == "stopped_manual"
    assert admin.delete(f"/api/sequences/{seq['id']}").status_code == 204
    assert err(admin.post("/api/sequences/NOPE/enroll", json={"company_ids": ["x"]})) == "not_found"
    assert admin.post(f"/api/sequences/{seq['id']}/enroll", json={}).status_code == 422


# ---- gateway client and health -----------------------------------------------------------------------
def _client(handler: Any) -> GatewayClient:
    return GatewayClient("http://gw.test", "TOKEN", transport=httpx.MockTransport(handler))


def test_gateway_client_token_routes_and_error_mapping() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        path = request.url.path
        if path.endswith("/send"):
            body = json.loads(request.content)
            if body["jid"].startswith("504"):
                return httpx.Response(504, json={"error": {"code": "send_timeout", "message": "t"}})
            if body["jid"].startswith("503"):
                return httpx.Response(503, json={"error": {"code": "not_connected", "message": "n"}})
            if body["jid"].startswith("hang"):
                raise httpx.ReadTimeout("slow", request=request)
            return httpx.Response(200, json={"wa_message_id": "W1", "timestamp": 1})
        if path.endswith("/read"):
            return httpx.Response(204)
        if path == "/accounts/missing/status":
            return httpx.Response(404, json={"error": {"code": "account_not_found", "message": "x"}})
        if path.startswith("/accounts/A1/profile/"):
            return httpx.Response(200, json={"jid": "x", "business_name": "ب"})
        return httpx.Response(502, json={"error": {"code": "wa_error", "message": "refused"}})

    async def run() -> None:
        c = _client(handler)
        out = await c.send("A1", "966500000001@s.whatsapp.net", text="مرحبا", typing_ms=3500)
        assert out == {"wa_message_id": "W1", "timestamp": 1}
        sent = json.loads(seen[-1].content)
        assert sent == {"jid": "966500000001@s.whatsapp.net", "text": "مرحبا", "typing_ms": 3500}
        assert seen[-1].headers["X-Gateway-Token"] == "TOKEN"
        with pytest.raises(GatewaySendTimeout):
            await c.send("A1", "504@s.whatsapp.net", text="x")
        with pytest.raises(GatewaySendTimeout):
            await c.send("A1", "hang@s.whatsapp.net", text="x")  # read timeout: may have been sent
        with pytest.raises(GatewayNotConnected) as nc:
            await c.send("A1", "503@s.whatsapp.net", text="x")
        assert nc.value.status == 409 and nc.value.code == "wa_not_connected"
        assert await c.read("A1", "j", ["1"]) is None
        with pytest.raises(GatewayError) as missing:
            await c.status("missing")
        assert missing.value.code == "wa_account_not_found" and missing.value.status == 404
        with pytest.raises(GatewayError) as refused:
            await c.check("A1", ["+966500000001"])
        assert refused.value.code == "wa_error" and refused.value.gateway_status == 502
        assert (await c.profile("A1", "966500000001@s.whatsapp.net"))["business_name"] == "ب"
        assert seen[-1].url.raw_path.endswith(b"/profile/966500000001%40s.whatsapp.net")
        await c.aclose()

    asyncio.run(run())


def test_gateway_unreachable_is_typed_and_health_reports_accounts(
    admin: TestClient, fake_gateway: FakeGatewayClient
) -> None:
    async def down() -> None:
        c = GatewayClient("http://127.0.0.1:9", "T", timeout=2)
        with pytest.raises(GatewayUnavailable) as exc:
            await c.health(timeout=2)
        assert exc.value.code == "gateway_unavailable" and exc.value.status == 503
        assert exc.value.message_ar == "بوابة واتساب غير متاحة"
        await c.aclose()

    asyncio.run(down())
    acc = connected_account(label="صحة")
    fake_gateway.status_by_account[acc] = "connected"
    deadline = time.monotonic() + 5
    gw: dict[str, Any] = {}
    while time.monotonic() < deadline:
        gw = admin.get("/api/health").json()["components"].get("gateway", {})
        if gw.get("status") == "ok" and gw.get("accounts"):
            break
        time.sleep(0.1)
    assert gw["reachable"] is True and gw["fake"] is True
    assert gw["accounts"][0]["id"] == acc and gw["accounts"][0]["state"] == "connected"
    assert gw["accounts"][0]["daily_cap"] == 50 and gw["accounts"][0]["sends_today"] == 0
    with read_session() as s:
        assert s.get(WaAccount, acc).label == "صحة"
    # test settings: no startup call to a gateway; the flush itself still works when asked
    assert not fake_gateway.called("flush_outbox")
    from app.wa import gateway as wa_gateway

    asyncio.run(wa_gateway._flush_outbox_soon(force=True))
    assert fake_gateway.called("flush_outbox")
