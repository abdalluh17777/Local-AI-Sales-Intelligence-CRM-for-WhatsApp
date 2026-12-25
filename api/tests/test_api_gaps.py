"""API gaps asked for by the web client: message media, report ranges, memory company names,
template filters and archiving, recipients reply text and colour counts, not-contacted audiences, the stored
plan in the monitor, typed monitor/results, enroll skips with names, conversation delete, account delete,
company facets, export by ids, audit dates, board status, calendar company, user pickers, Today badges, phone
isolation in notifications, quotes/contacts columns."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.gateway)
from __future__ import annotations

import io
from datetime import timedelta
from pathlib import Path
from typing import Any

import openpyxl
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.time import now_utc, riyadh_today
from app.db.session import SessionLocal, write_session
from app.models import (
    Activity,
    AiSuggestion,
    Campaign,
    CampaignRecipient,
    Conversation,
    Message,
    Notification,
    Quote,
    Template,
    WaAccount,
)
from app.services.notifications import isolate_phones, notify
from tests.conftest import err
from tests.fixtures.gateway import (  # noqa: F401
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    person,
    wp4_settings,
)


def _conversation(company_id: str | None, contact_id: str | None, state: str = "closed", **extra: Any) -> str:
    with write_session() as s:
        conv = Conversation(
            company_id=company_id,
            contact_id=contact_id,
            wa_jid="966550000001@s.whatsapp.net",
            state=state,
            **extra,
        )
        s.add(conv)
        s.flush()
        return conv.id


def _message(conv_id: str, direction: str, body: str | None, minutes_ago: int, **extra: Any) -> str:
    with write_session() as s:
        m = Message(
            conversation_id=conv_id,
            direction=direction,
            body=body,
            status="read" if direction == "inbound" else "delivered",
            occurred_at=now_utc() - timedelta(minutes=minutes_ago),
            **extra,
        )
        s.add(m)
        s.flush()
        return m.id


# ---- media ------------------------------------------------------------------------------------------------
def test_message_media_is_streamed_from_the_allowed_folders(admin: TestClient, settings: Any) -> None:
    conv = _conversation(None, None, state="replied")
    folder = Path(settings.gateway_media_dir) / "ACC"
    folder.mkdir(parents=True)
    image = folder / "IMG1.jpg"
    image.write_bytes(b"\xff\xd8\xff fake jpeg")
    mid = _message(conv, "inbound", None, 5, media_path=str(image), media_mime="image/jpeg")
    detail = admin.get(f"/api/conversations/{conv}").json()
    assert detail["messages"][0]["media_url"] == f"/api/messages/{mid}/media"
    r = admin.get(f"/api/messages/{mid}/media")
    assert r.status_code == 200 and r.content == b"\xff\xd8\xff fake jpeg"
    assert r.headers["content-type"] == "image/jpeg" and r.headers["content-disposition"].startswith("inline")
    outside = Path(settings.data_dir) / "secrets.json"
    bad = _message(conv, "inbound", None, 4, media_path=str(outside), media_mime="application/json")
    assert err(admin.get(f"/api/messages/{bad}/media")) == "file_missing"
    no_media = _message(conv, "inbound", "نص", 3)
    assert err(admin.get(f"/api/messages/{no_media}/media")) == "no_media"
    assert TestClient(admin.app).get(f"/api/messages/{mid}/media").status_code == 401
    doc = folder / "DOC1.pdf"
    doc.write_bytes(b"%PDF")
    pdf = _message(conv, "inbound", None, 2, media_path=str(doc), media_mime="application/pdf")
    assert admin.get(f"/api/messages/{pdf}/media").headers["content-disposition"].startswith("attachment")


# ---- reports range -----------------------------------------------------------------------------------------
def test_every_report_accepts_range(admin: TestClient) -> None:
    for name in (
        "funnel",
        "reply-heatmap",
        "campaigns",
        "templates",
        "activity",
        "pipeline",
        "response-times",
    ):
        r = admin.get(f"/api/reports/{name}", params={"range": "7d"})
        assert r.status_code == 200, (name, r.text)
        assert r.json()["period"]["days"] == 7, name
    assert admin.get("/api/reports/funnel", params={"range": "90d"}).json()["period"]["days"] == 90
    assert admin.get("/api/reports/funnel", params={"range": "5d"}).status_code == 422


# ---- memory, templates -------------------------------------------------------------------------------------
def test_memory_items_carry_the_company_name(admin: TestClient) -> None:
    company = admin.post("/api/companies", json={"name": "شركة الملاحظات"}).json()
    r = admin.post(f"/api/companies/{company['id']}/memory", json={"title": "ملاحظة", "body_md": "نص"})
    assert r.status_code in (200, 201), r.text
    items = admin.get("/api/memory", params={"company_id": company["id"]}).json()["items"]
    assert items[0]["company_name"] == "شركة الملاحظات"
    with SessionLocal() as s:
        from app.models import MemoryDocument

        doc = s.get(MemoryDocument, items[0]["id"])
        assert doc.meta_json["key"].startswith(f"company/{company['id']}/") and not doc.body_md.startswith(
            "<!--"
        )


def test_templates_filter_by_class_and_archive_when_in_use(admin: TestClient) -> None:
    body = "مرحباً {{ contact.first_name }}، معكم {{ sender.company }} بخصوص {{ company.name }}."
    a1 = admin.post("/api/templates", json={"name": "قالب A1", "body": body, "audience_class": "A1"}).json()
    anyone = admin.post("/api/templates", json={"name": "قالب عام", "body": body}).json()
    ids = lambda r: {t["id"] for t in r.json()["items"]}  # noqa: E731
    assert ids(admin.get("/api/templates", params={"audience_class": "A1"})) == {a1["id"]}
    assert ids(admin.get("/api/templates", params={"audience_class": "A1,none"})) == {a1["id"], anyone["id"]}
    with write_session() as s:
        s.add(Campaign(name="حملة", template_id=a1["id"]))
    r = admin.delete(f"/api/templates/{a1['id']}")
    assert r.status_code == 409 and err(r) == "template_in_use"
    r = admin.delete(f"/api/templates/{a1['id']}", params={"archive": 1})
    assert r.status_code == 200 and r.json()["is_active"] is False and r.json()["name"] == "قالب A1 (مؤرشف)"
    assert admin.delete(f"/api/templates/{anyone['id']}", params={"archive": 1}).status_code == 204
    with SessionLocal() as s:
        assert s.get(Template, anyone["id"]) is None


# ---- campaigns ---------------------------------------------------------------------------------------------
def _template(admin: TestClient) -> str:
    body = "مرحباً {{ contact.first_name }}، معكم {{ sender.company }} بخصوص {{ company.name }}."
    return admin.post("/api/templates", json={"name": "قالب", "body": body}).json()["id"]


def test_recipients_reply_text_and_colour_counts(admin: TestClient) -> None:
    p1 = person(admin, "شركة الرد", "0551000001")
    p2 = person(admin, "شركة بلا رد", "0551000002")
    c = admin.post("/api/campaigns", json={"name": "حملة", "template_id": _template(admin)}).json()
    out = admin.post(
        f"/api/campaigns/{c['id']}/audience",
        json={"filter": {"company_ids": [p1["company_id"], p2["company_id"]]}},
    ).json()
    assert out["included"] == 2
    conv = _conversation(p1["company_id"], p1["contact_id"], state="replied")
    sent = _message(conv, "outbound", "رسالة الحملة", 30, campaign_id=c["id"])
    _message(conv, "inbound", "رد قديم قبل الحملة", 40)
    _message(conv, "inbound", "مهتم، أرسلوا التفاصيل", 10)
    _message(conv, "inbound", "ورد ثانٍ", 5)
    with write_session() as s:
        r = s.scalars(select(CampaignRecipient).where(CampaignRecipient.company_id == p1["company_id"])).one()
        r.message_id = sent
        r.status = "replied"
    page = admin.get(f"/api/campaigns/{c['id']}/recipients").json()
    by_company = {i["company_id"]: i for i in page["items"]}
    assert by_company[p1["company_id"]]["reply_text"] == "مهتم، أرسلوا التفاصيل"
    assert by_company[p1["company_id"]]["replied_at"] is not None
    assert by_company[p2["company_id"]]["reply_text"] is None
    assert page["counts_by_color"] == {"green": 2}
    filtered = admin.get(f"/api/campaigns/{c['id']}/recipients", params={"color": "red"}).json()
    assert filtered["total"] == 0 and filtered["counts_by_color"] == {"green": 2}


def test_not_contacted_days_leaves_recent_companies_out(admin: TestClient) -> None:
    recent = person(admin, "تواصلنا معها", "0551000003")
    old = person(admin, "تواصلنا قديمًا", "0551000004")
    fresh = person(admin, "لم نتواصل", "0551000005")
    called = person(admin, "اتصلنا بها", "0551000006")
    conv = _conversation(recent["company_id"], recent["contact_id"], state="awaiting_reply")
    _message(conv, "outbound", "مرحبا", 60 * 24 * 2)
    conv2 = _conversation(old["company_id"], old["contact_id"], state="awaiting_reply")
    _message(conv2, "outbound", "مرحبا", 60 * 24 * 40)
    admin.post(
        "/api/activities", json={"kind": "call", "company_id": called["company_id"], "summary": "اتصال"}
    )
    c = admin.post(
        "/api/campaigns", json={"name": "حملة", "template_id": _template(admin), "dedupe_days": 0}
    ).json()
    ids = [x["company_id"] for x in (recent, old, fresh, called)]
    out = admin.post(
        f"/api/campaigns/{c['id']}/audience", json={"filter": {"company_ids": ids, "not_contacted_days": 30}}
    ).json()
    assert out == {"total": 2, "included": 2, "excluded": 0, "by_reason": {}}
    rows = admin.get(f"/api/campaigns/{c['id']}/recipients").json()["items"]
    assert {r["company_id"] for r in rows} == {old["company_id"], fresh["company_id"]}


def test_plan_is_stored_and_monitor_results_are_typed(admin: TestClient, app: Any) -> None:
    from tests.fixtures.gateway import next_business_day

    account = connected_account()
    p1 = person(admin, "شركة الخطة", "0551000007")
    c = admin.post(
        "/api/campaigns",
        json={
            "name": "حملة الخطة",
            "template_id": _template(admin),
            "wa_account_ids": [account],
            "window_start": next_business_day(10).isoformat(),
            "window_end": (next_business_day(10) + timedelta(days=2)).isoformat(),
        },
    ).json()
    admin.post(f"/api/campaigns/{c['id']}/audience", json={"filter": {"company_ids": [p1["company_id"]]}})
    plan = admin.post(f"/api/campaigns/{c['id']}/plan").json()
    assert plan["planned"] == 1
    monitor = admin.get(f"/api/campaigns/{c['id']}/monitor").json()
    assert monitor["plan"]["planned"] == 1 and monitor["plan"]["buckets"]["days"][0]["count"] == 1
    assert monitor["plan"]["buckets"]["hours"] == plan["buckets"]["hours"]
    results = admin.get(f"/api/campaigns/{c['id']}/results").json()
    assert results["funnel"]["recipients"] == 1 and results["campaign"]["id"] == c["id"]
    schema = app.openapi()["paths"]["/api/campaigns/{campaign_id}/monitor"]["get"]["responses"]["200"]
    assert schema["content"]["application/json"]["schema"]["$ref"].endswith("/MonitorOut")
    schema = app.openapi()["paths"]["/api/campaigns/{campaign_id}/results"]["get"]["responses"]["200"]
    assert schema["content"]["application/json"]["schema"]["$ref"].endswith("/ResultsOut")


def test_enroll_skips_carry_the_company_name(admin: TestClient) -> None:
    seq = admin.post(
        "/api/sequences",
        json={"name": "تسلسل", "steps": [{"delay_days": 1, "template_id": _template(admin)}]},
    ).json()
    company = admin.post("/api/companies", json={"name": "شركة بلا جوال"}).json()
    out = admin.post(f"/api/sequences/{seq['id']}/enroll", json={"company_ids": [company["id"]]}).json()
    assert out["skipped"] == [
        {"company_id": company["id"], "company_name": "شركة بلا جوال", "reason": "no_mobile"}
    ]


# ---- conversations, accounts -------------------------------------------------------------------------------
def test_admin_deletes_a_closed_conversation_with_its_messages(
    admin: TestClient, operator: TestClient
) -> None:
    p = person(admin, "شركة المحادثة", "0551000008")
    conv = _conversation(p["company_id"], p["contact_id"], state="engaged")
    mid = _message(conv, "inbound", "رسالة للبحث فريدة", 3)
    campaign_id = _campaign()
    with write_session() as s:
        from app.db import fts

        fts.index_message(s, s.get(Message, mid))
        s.add(
            Activity(
                kind="wa_message",
                company_id=p["company_id"],
                ref_table="messages",
                ref_id=mid,
                occurred_at=now_utc(),
            )
        )
        s.add(
            CampaignRecipient(
                campaign_id=campaign_id, company_id=p["company_id"], message_id=mid, status="sent"
            )
        )
        s.add(AiSuggestion(kind="reply", conversation_id=conv, payload_json={}, decision="pending"))
    assert operator.delete(f"/api/conversations/{conv}").status_code == 403
    r = admin.delete(f"/api/conversations/{conv}")
    assert r.status_code == 409 and err(r) == "conversation_active"
    r = admin.delete(f"/api/conversations/{conv}", params={"force": 1})
    assert r.status_code == 200 and r.json() == {"id": conv, "deleted": True, "messages": 1}
    with SessionLocal() as s:
        assert s.get(Conversation, conv) is None and s.get(Message, mid) is None
        assert s.scalars(select(Activity).where(Activity.ref_id == mid)).all() == []
        assert s.scalars(select(CampaignRecipient)).one().message_id is None
        assert s.scalars(select(AiSuggestion)).all() == []
    assert admin.get("/api/search", params={"q": "فريدة"}).json().get("messages") in ([], None)
    assert admin.get("/api/audit", params={"action": "conversation.delete"}).json()["total"] == 1


def _campaign() -> str:
    with write_session() as s:
        c = Campaign(name="حملة للحذف")
        s.add(c)
        s.flush()
        return c.id


def test_account_delete_once_its_conversations_are_gone(admin: TestClient, fake_gateway: Any) -> None:
    with write_session() as s:
        a = WaAccount(label="تجريبي", status="logged_out")
        s.add(a)
        s.flush()
        account_id = a.id
    conv = _conversation(None, None, state="closed", wa_account_id=account_id)
    r = admin.delete(f"/api/wa/accounts/{account_id}")
    assert r.status_code == 409 and err(r) == "has_conversations"
    assert admin.delete(f"/api/conversations/{conv}").status_code == 200
    assert admin.delete(f"/api/wa/accounts/{account_id}").status_code == 204


# ---- companies, exports, audit, deals, calendar, users -----------------------------------------------------
def test_company_facets_and_export_by_ids(admin: TestClient) -> None:
    a = admin.post(
        "/api/companies", json={"name": "أ", "city": "الرياض", "type": "مطور", "audit_class": "A1"}
    ).json()
    b = admin.post("/api/companies", json={"name": "ب", "city": "الرياض", "audit_class": "B"}).json()
    admin.post("/api/companies", json={"name": "ج", "city": "جدة"})
    facets = admin.get("/api/companies/facets").json()
    assert facets["cities"] == [{"value": "الرياض", "count": 2}, {"value": "جدة", "count": 1}]
    assert {"value": "مطور", "count": 1} in facets["types"] and {"value": None, "count": 2} in facets["types"]
    assert {"value": "A1", "count": 1} in facets["classes"]
    admin.post(f"/api/companies/{b['id']}/archive")
    r = admin.get("/api/exports/companies.xlsx", params={"ids": f"{a['id']},{b['id']}"})
    assert r.status_code == 200
    sheet = openpyxl.load_workbook(io.BytesIO(r.content)).active
    names = {row[0] for row in sheet.iter_rows(min_row=2, values_only=True)}
    assert names == {"أ", "ب"}  # a hand-picked selection includes the archived one


def test_audit_date_filters(admin: TestClient) -> None:
    admin.post("/api/companies", json={"name": "شركة للتدقيق"})
    today = riyadh_today()
    total = admin.get("/api/audit", params={"from": today.isoformat(), "to": today.isoformat()}).json()[
        "total"
    ]
    assert total >= 2
    past = (today - timedelta(days=10)).isoformat()
    assert admin.get("/api/audit", params={"to": past}).json()["total"] == 0
    r = admin.get("/api/audit", params={"from": today.isoformat(), "to": past})
    assert r.status_code == 422 and err(r) == "invalid_range"


def test_board_status_and_calendar_company_filters(admin: TestClient) -> None:
    company = admin.post("/api/companies", json={"name": "شركة اللوحة"}).json()
    other = admin.post("/api/companies", json={"name": "شركة أخرى"}).json()
    won = admin.post(
        "/api/deals", json={"company_id": company["id"], "title": "مكسوبة", "plan": "basic"}
    ).json()
    admin.post("/api/deals", json={"company_id": company["id"], "title": "مفتوحة", "plan": "basic"})
    admin.post(f"/api/deals/{won['id']}/won")
    titles = lambda board: [d["title"] for st in board["stages"] for d in st["deals"]]  # noqa: E731
    assert titles(admin.get("/api/deals/board", params={"status": "won"}).json()) == ["مكسوبة"]
    assert titles(admin.get("/api/deals/board", params={"status": "open"}).json()) == ["مفتوحة"]
    assert admin.get("/api/deals/board", params={"status": "x"}).status_code == 422
    due = (now_utc() + timedelta(hours=2)).isoformat()
    admin.post("/api/tasks", json={"title": "مهمة 1", "company_id": company["id"], "due_at": due})
    admin.post("/api/tasks", json={"title": "مهمة 2", "company_id": other["id"], "due_at": due})
    cal = admin.get("/api/tasks/calendar", params={"company_id": company["id"]}).json()
    assert [t["title"] for d in cal["days"] for t in d["tasks"]] == ["مهمة 1"]


def test_user_pickers_for_any_role(admin: TestClient, operator: TestClient) -> None:
    picks = operator.get("/api/users", params={"all": 1}).json()
    assert sorted(p["name"] for p in picks) == ["المشرف", "مشغل أول"] and set(picks[0]) == {"id", "name"}
    assert operator.get("/api/users").status_code == 403
    assert "email" in admin.get("/api/users").json()[0]


# ---- today badges, notifications, columns ------------------------------------------------------------------
def test_today_badges(admin: TestClient) -> None:
    company = admin.post("/api/companies", json={"name": "شركة الشارات"}).json()
    admin.post(
        "/api/tasks", json={"title": "اليوم", "due_at": (now_utc() + timedelta(minutes=5)).isoformat()}
    )
    admin.post("/api/tasks", json={"title": "متأخرة", "due_at": (now_utc() - timedelta(days=1)).isoformat()})
    _conversation(company["id"], None, state="replied", unread_count=2)
    _conversation(None, None, state="replied", ai_intent_latest="suspected_opt_out")
    badges = admin.get("/api/today/badges", params={"refresh": 1}).json()
    assert badges == {"today": 1, "overdue": 1, "inbox_unread": 1, "needs_attention": 1}
    admin.post("/api/tasks", json={"title": "أخرى", "due_at": (now_utc() + timedelta(minutes=9)).isoformat()})
    assert admin.get("/api/today/badges").json()["today"] == 1  # cached for 15 s
    assert admin.get("/api/today/badges", params={"refresh": 1}).json()["today"] == 2


def test_notification_phones_are_isolated(admin: TestClient) -> None:
    assert isolate_phones("رد جديد من +966551234567") == "رد جديد من ⁦+966551234567⁩"
    assert isolate_phones("اتصل على 055 123 4567 الآن") == "اتصل على ⁦055 123 4567⁩ الآن"
    assert isolate_phones("بتاريخ 2026-10-04 أُرسلت 40 رسالة") == "بتاريخ 2026-10-04 أُرسلت 40 رسالة"
    once = isolate_phones("+966551234567")
    assert isolate_phones(once) == once  # not wrapped twice
    with write_session() as s:
        notify(s, None, "test", "رد جديد من +966551234567", "الرقم 0551234567")
    with SessionLocal() as s:
        n = s.scalars(select(Notification).where(Notification.kind == "test")).first()
        assert n.title == "رد جديد من ⁦+966551234567⁩" and n.body == "الرقم ⁦0551234567⁩"


def test_quote_meta_and_contact_source_columns(admin: TestClient) -> None:
    company = admin.post("/api/companies", json={"name": "شركة العرض"}).json()
    deal = admin.post(
        "/api/deals", json={"company_id": company["id"], "title": "صفقة", "plan": "basic"}
    ).json()
    q = admin.post(
        "/api/quotes", json={"deal_id": deal["id"], "notes": "شامل التدريب", "valid_days": 15}
    ).json()
    assert q["notes"] == "شامل التدريب" and q["valid_days"] == 15
    with SessionLocal() as s:
        row = s.get(Quote, q["id"])
        assert row.meta_json["notes"] == "شامل التدريب" and "notes" not in row.totals_json
        row_totals = dict(row.totals_json)
    with write_session() as s:  # an older row (notes inside totals_json) is still read
        row = s.get(Quote, q["id"])
        row.totals_json = {**row_totals, "notes": "قديمة", "valid_days": 20}
        row.meta_json = None
    assert admin.get(f"/api/quotes/{q['id']}").json()["notes"] == "قديمة"
    contact = admin.post("/api/contacts", json={"full_name": "س", "company_id": company["id"]}).json()
    assert contact["source"] == "manual"
    contact = admin.post("/api/contacts", json={"full_name": "ص", "source": "website"}).json()
    assert contact["source"] == "website"
