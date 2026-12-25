"""/api/reports/* on a small, hand-checked dataset (September 2026, Asia/Riyadh).

Seeded story (Riyadh local times; 2026-09-06 is a Sunday):

* 8 active companies + 1 archived; campaign «حملة سبتمبر» (template «افتتاحية» A/B) to C1..C6 and C8 (C7
  excluded); C1 replies in 30 min, gets a quote and is won; C2 replies in 2 h (not now); C3 replies in 5 h
  (interested), its deal reached «عرض/ديمو» and was lost; C4 answers only a manual follow-up 3 days later
  (wants price); C5 never answers; C6 opts out after 2 days; C8's send failed; C9 (archived) talks to an
  operator directly.
* operators: the admin and «مشغل أول»; shifts, calls, a completed task, AI suggestion decisions.
"""

from __future__ import annotations

import csv
import io
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event, select

from app.core.normalize import normalize_company_name
from app.core.time import RIYADH, riyadh_today, sunday_based_weekday
from app.db import session as db_session
from app.db.session import write_session
from app.models import (
    Activity,
    AiSuggestion,
    Campaign,
    CampaignRecipient,
    Company,
    Contact,
    ContactChannel,
    Conversation,
    Deal,
    Message,
    PipelineStage,
    Quote,
    Shift,
    Template,
    TemplateVariant,
    WaAccount,
)
from tests.conftest import err

SEPT = {"from": "2026-09-01", "to": "2026-09-30"}
ENDPOINTS = (
    "overview",
    "funnel",
    "reply-heatmap",
    "campaigns",
    "templates",
    "activity",
    "pipeline",
    "response-times",
)


def at(day: str, hm: str) -> datetime:
    """Riyadh local wall time -> aware UTC."""

    return datetime.fromisoformat(f"{day}T{hm}:00").replace(tzinfo=RIYADH).astimezone(UTC)


# --------------------------------------------------------------------------------------------------------
# Seed
# --------------------------------------------------------------------------------------------------------
def _seed(admin_id: str, op_id: str) -> SimpleNamespace:
    ids = SimpleNamespace(admin=admin_id, op=op_id)
    with write_session() as s:
        stage = {st.name: st for st in s.scalars(select(PipelineStage))}
        pipe_id = stage["جديد"].pipeline_id
        w1 = WaAccount(label="الرقم الرئيسي", phone_e164="+966500000001", status="connected", is_default=True)
        w2 = WaAccount(label="الرقم الثاني", phone_e164="+966500000002", status="connected")
        s.add_all([w1, w2])
        s.flush()
        ids.w1, ids.w2 = w1.id, w2.id

        specs = [  # key, name, class, city, owner, archived
            ("c1", "شركة الأفق", "A1", "الرياض", admin_id, False),
            ("c2", "شركة البناء", "A1", "الرياض", admin_id, False),
            ("c3", "شركة الإعمار", "A2", "جدة", op_id, False),
            ("c4", "شركة الديار", "B", "جدة", op_id, False),
            ("c5", "شركة المدار", "B", "الرياض", op_id, False),
            ("c6", "شركة الركن", "C", "الدمام", None, False),
            ("c7", "شركة السهم", "A1", "الدمام", admin_id, False),
            ("c8", "شركة النخبة", "X", None, None, False),
            ("c9", "شركة مؤرشفة", "A1", "الرياض", admin_id, True),
        ]
        company: dict[str, Company] = {}
        contact: dict[str, Contact] = {}
        for i, (key, name, cls, city, owner, archived) in enumerate(specs, start=1):
            c = Company(
                name=name,
                name_normalized=normalize_company_name(name),
                audit_class=cls,
                city=city,
                owner_user_id=owner,
                is_archived=archived,
                lifecycle_stage="contacted",
            )
            s.add(c)
            s.flush()
            k = Contact(company_id=c.id, full_name=f"جهة {i}", name_normalized=f"جهة {i}")
            s.add(k)
            s.flush()
            s.add(
                ContactChannel(
                    contact_id=k.id,
                    kind="mobile",
                    value_raw=f"05000000{i:02d}",
                    value_e164=f"+9665000000{i:02d}",
                    wa_jid=f"9665000000{i:02d}@s.whatsapp.net",
                )
            )
            company[key], contact[key] = c, k
        ids.company = {k: c.id for k, c in company.items()}
        ids.contact = {k: c.id for k, c in contact.items()}

        t1 = Template(name="افتتاحية", purpose="opening", body="مرحبا {{ contact.full_name }}")
        t2 = Template(name="متابعة", purpose="followup", body="نذكركم")
        t3 = Template(name="قالب غير مستخدم", purpose="value", body="—")
        s.add_all([t1, t2, t3])
        s.flush()
        va = TemplateVariant(template_id=t1.id, label="A", body="أ")
        vb = TemplateVariant(template_id=t1.id, label="B", body="ب")
        s.add_all([va, vb])
        s.flush()
        ids.t1, ids.t2, ids.t3, ids.va, ids.vb = t1.id, t2.id, t3.id, va.id, vb.id

        cp1 = Campaign(
            name="حملة سبتمبر",
            status="running",
            template_id=t1.id,
            launched_at=at("2026-09-06", "09:00"),
            launched_by=admin_id,
            created_at=at("2026-09-05", "12:00"),
        )
        cp2 = Campaign(
            name="حملة يوليو",
            status="completed",
            template_id=t1.id,
            launched_at=at("2026-07-02", "09:00"),
            created_at=at("2026-07-01", "09:00"),
        )
        cp3 = Campaign(
            name="حملة مسودة", status="draft", template_id=t1.id, created_at=at("2026-09-20", "10:00")
        )
        s.add_all([cp1, cp2, cp3])
        s.flush()
        ids.cp1, ids.cp2, ids.cp3 = cp1.id, cp2.id, cp3.id

        account = {"c5": w2.id, "c6": w2.id}
        conv_spec = {  # state, intent, last inbound
            "c1": ("engaged", "wants_demo", at("2026-09-06", "10:30")),
            "c2": ("engaged", "not_now", at("2026-09-06", "12:05")),
            "c3": ("replied", "interested", at("2026-09-07", "14:00")),
            "c4": ("replied", "wants_price", at("2026-09-10", "10:45")),
            "c5": ("awaiting_reply", None, at("2026-08-20", "11:00")),
            "c6": ("opted_out", "opt_out", at("2026-09-10", "09:05")),
            "c8": ("new", None, None),
            "c9": ("closed", "interested", at("2026-09-09", "10:20")),
        }
        conv: dict[str, Conversation] = {}
        for key, (state, intent, last_in) in conv_spec.items():
            cv = Conversation(
                wa_account_id=account.get(key, w1.id),
                company_id=company[key].id,
                contact_id=contact[key].id,
                wa_jid=f"{key}@s.whatsapp.net",
                state=state,
                ai_intent_latest=intent,
                last_inbound_at=last_in,
            )
            s.add(cv)
            conv[key] = cv
        s.flush()
        ids.conv = {k: c.id for k, c in conv.items()}

        def msg(key: str, direction: str, when: datetime, status: str, **kw: Any) -> Message:
            m = Message(
                conversation_id=conv[key].id, direction=direction, occurred_at=when, status=status, **kw
            )
            s.add(m)
            s.flush()
            return m

        camp = {"campaign_id": cp1.id, "template_id": t1.id}
        m1 = msg("c1", "outbound", at("2026-09-06", "10:00"), "read", template_variant_id=va.id, **camp)
        msg("c1", "inbound", at("2026-09-06", "10:30"), "read")
        msg("c1", "outbound", at("2026-09-06", "11:00"), "delivered", sent_by_user_id=admin_id)
        m2 = msg("c2", "outbound", at("2026-09-06", "10:05"), "delivered", template_variant_id=va.id, **camp)
        msg("c2", "inbound", at("2026-09-06", "12:05"), "read")
        msg("c2", "outbound", at("2026-09-07", "13:05"), "sent", sent_by_user_id=op_id)  # +25 h
        m3 = msg("c3", "outbound", at("2026-09-07", "09:00"), "read", template_variant_id=vb.id, **camp)
        msg("c3", "inbound", at("2026-09-07", "14:00"), "read")
        m4 = msg("c4", "outbound", at("2026-09-07", "09:10"), "delivered", template_variant_id=vb.id, **camp)
        msg(
            "c4",
            "outbound",
            at("2026-09-10", "10:00"),
            "read",
            template_id=t2.id,
            sent_by_user_id=admin_id,
        )
        msg("c4", "inbound", at("2026-09-10", "10:45"), "read")
        m20 = msg(
            "c5",
            "outbound",
            at("2026-07-02", "10:00"),
            "read",
            campaign_id=cp2.id,
            template_id=t1.id,
            template_variant_id=va.id,
        )
        msg("c5", "outbound", at("2026-08-20", "10:00"), "read", sent_by_user_id=admin_id)
        msg("c5", "inbound", at("2026-08-20", "11:00"), "read")
        m5 = msg("c5", "outbound", at("2026-09-08", "09:00"), "sent", template_variant_id=vb.id, **camp)
        m6 = msg("c6", "outbound", at("2026-09-08", "09:05"), "read", template_variant_id=va.id, **camp)
        msg("c6", "inbound", at("2026-09-10", "09:05"), "read", body="توقف")
        m8 = msg("c8", "outbound", at("2026-09-08", "10:00"), "failed", template_variant_id=vb.id, **camp)
        msg("c9", "outbound", at("2026-09-09", "10:00"), "delivered", sent_by_user_id=op_id)
        msg("c9", "inbound", at("2026-09-09", "10:20"), "read")

        recipients = [  # company, variant, status, message
            ("c1", va.id, "replied", m1),
            ("c2", va.id, "replied", m2),
            ("c3", vb.id, "replied", m3),
            ("c4", vb.id, "delivered", m4),
            ("c5", vb.id, "sent", m5),
            ("c6", va.id, "opted_out", m6),
            ("c7", va.id, "excluded", None),
            ("c8", vb.id, "failed", m8),
        ]
        for key, variant, status, m in recipients:
            s.add(
                CampaignRecipient(
                    campaign_id=cp1.id,
                    company_id=company[key].id,
                    contact_id=contact[key].id,
                    variant_id=variant,
                    status=status,
                    message_id=m.id if m else None,
                    send_at=m.occurred_at if m else None,
                )
            )
        s.add(
            CampaignRecipient(
                campaign_id=cp2.id,
                company_id=company["c5"].id,
                contact_id=contact["c5"].id,
                variant_id=va.id,
                status="read",
                message_id=m20.id,
                send_at=m20.occurred_at,
            )
        )
        contact["c6"].consent_status = "opted_out"
        contact["c6"].opted_out_at = at("2026-09-10", "09:05")

        def deal(
            key: str, stage_name: str, value: float, prob: int, owner: str, created: datetime, **kw: Any
        ) -> Deal:
            d = Deal(
                company_id=company[key].id,
                pipeline_id=pipe_id,
                stage_id=stage[stage_name].id,
                title=f"صفقة {key}",
                value_sar=value,
                probability=prob,
                owner_user_id=owner,
                created_at=created,
                **kw,
            )
            s.add(d)
            s.flush()
            return d

        d1 = deal(
            "c1",
            "مكسوبة",
            33000.0,
            100,
            admin_id,
            at("2026-09-07", "11:00"),
            won_at=at("2026-09-20", "15:00"),
        )
        s.add(Quote(deal_id=d1.id, number="Q-2026-0001", status="sent", created_at=at("2026-09-10", "10:00")))
        d3 = deal(
            "c3",
            "مفقودة",
            15000.0,
            0,
            op_id,
            at("2026-09-08", "11:00"),
            lost_at=at("2026-09-25", "12:00"),
            lost_reason="السعر مرتفع",
        )
        deal("c5", "تم التواصل", 15000.0, 10, op_id, at("2026-09-10", "11:00"))
        deal(
            "c7",
            "عرض/ديمو",
            33000.0,
            60,
            admin_id,
            at("2026-09-12", "11:00"),
            expected_close_on=riyadh_today() + timedelta(days=20),
        )
        deal(
            "c9", "مفقودة", 15000.0, 0, admin_id, at("2026-06-01", "10:00"), lost_at=at("2026-06-15", "10:00")
        )
        deal(
            "c9",
            "مكسوبة",
            14900.0,
            100,
            admin_id,
            at("2026-05-01", "10:00"),
            won_at=at("2026-05-10", "10:00"),
        )
        ids.d1, ids.d3 = d1.id, d3.id

        def act(kind: str, key: str, when: datetime, actor: str, **kw: Any) -> None:
            s.add(
                Activity(kind=kind, company_id=company[key].id, occurred_at=when, actor_user_id=actor, **kw)
            )

        act("call", "c3", at("2026-09-07", "13:00"), op_id)
        act("call", "c5", at("2026-09-08", "12:00"), admin_id)
        act("task_done", "c4", at("2026-09-08", "13:00"), op_id)
        act("note", "c2", at("2026-09-09", "12:00"), admin_id)
        act(
            "stage_change",
            "c3",
            at("2026-09-15", "12:00"),
            op_id,
            deal_id=d3.id,
            payload_json={"to_stage_id": stage["عرض/ديمو"].id, "to_stage": "عرض/ديمو"},
        )
        act("call", "c1", at("2026-08-15", "12:00"), admin_id)  # outside September

        def suggestion(decision: str, by: str | None, decided: datetime | None, created: datetime) -> None:
            s.add(
                AiSuggestion(
                    kind="reply", decision=decision, decided_by=by, decided_at=decided, created_at=created
                )
            )

        suggestion("accepted", admin_id, at("2026-09-06", "11:00"), at("2026-09-06", "10:31"))
        suggestion("edited", admin_id, at("2026-09-07", "10:00"), at("2026-09-07", "09:30"))
        suggestion("rejected", op_id, at("2026-09-07", "14:00"), at("2026-09-07", "13:30"))
        suggestion("pending", None, None, at("2026-09-08", "09:00"))
        suggestion("accepted", op_id, at("2026-08-30", "10:00"), at("2026-08-30", "09:00"))

        s.add_all(
            [
                Shift(
                    user_id=admin_id, started_at=at("2026-09-06", "09:00"), ended_at=at("2026-09-06", "17:00")
                ),
                Shift(
                    user_id=op_id, started_at=at("2026-09-07", "08:00"), ended_at=at("2026-09-07", "16:30")
                ),
                Shift(
                    user_id=op_id, started_at=at("2026-08-31", "23:00"), ended_at=at("2026-09-01", "04:00")
                ),
            ]
        )
    return ids


@pytest.fixture
def world(admin: TestClient, operator: TestClient) -> SimpleNamespace:
    admin_id = admin.get("/api/auth/me").json()["user"]["id"]
    op_id = operator.get("/api/auth/me").json()["user"]["id"]
    ids = _seed(admin_id, op_id)
    ids.admin_client, ids.op_client = admin, operator
    return ids


def get(client: TestClient, path: str, **params: Any) -> dict[str, Any]:
    r = client.get(f"/api/reports/{path}", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def sept(client: TestClient, path: str, **params: Any) -> dict[str, Any]:
    return get(client, path, **SEPT, **params)


def steps(row: dict[str, Any]) -> list[int]:
    return [
        row[k]
        for k in ("targeted", "sent", "delivered", "read", "replied", "interested", "demo", "quote", "won")
    ]


# --------------------------------------------------------------------------------------------------------
# Access, periods, validation
# --------------------------------------------------------------------------------------------------------
def test_calendar_assumption() -> None:
    assert sunday_based_weekday(date(2026, 9, 6)) == 0  # the dataset's Sunday
    assert at("2026-09-06", "10:00") == datetime(2026, 9, 6, 7, 0, tzinfo=UTC)


def test_reports_require_login(app: FastAPI, admin: TestClient) -> None:
    anonymous = TestClient(app)
    for path in ENDPOINTS:
        r = anonymous.get(f"/api/reports/{path}")
        assert r.status_code == 401, path
        assert err(r) == "auth_required"


def test_operator_can_read_every_report(world: SimpleNamespace) -> None:
    for path in ENDPOINTS:
        assert world.op_client.get(f"/api/reports/{path}", params=SEPT).status_code == 200, path


def test_default_period_is_last_30_days(world: SimpleNamespace) -> None:
    period = get(world.admin_client, "overview")["period"]
    today = riyadh_today()
    assert period == {
        "from_date": (today - timedelta(days=29)).isoformat(),
        "to_date": today.isoformat(),
        "days": 30,
        "timezone": "Asia/Riyadh",
    }


def test_invalid_parameters(world: SimpleNamespace) -> None:
    c = world.admin_client
    r = c.get("/api/reports/overview", params={"from": "2026-09-30", "to": "2026-09-01"})
    assert r.status_code == 422 and err(r) == "invalid_range"
    assert c.get("/api/reports/funnel", params={"group_by": "planet"}).status_code == 422
    assert c.get("/api/reports/activity", params={"group_by": "week"}).status_code == 422
    assert c.get("/api/reports/overview", params={"range": "1y"}).status_code == 422
    assert c.get("/api/reports/overview", params={"format": "pdf"}).status_code == 422
    r = c.get("/api/reports/pipeline", params={"pipeline_id": "nope"})
    assert r.status_code == 404 and err(r) == "not_found"


# --------------------------------------------------------------------------------------------------------
# 1. Overview
# --------------------------------------------------------------------------------------------------------
def test_overview_september(world: SimpleNamespace) -> None:
    o = sept(world.admin_client, "overview")
    assert o["period"]["days"] == 30
    assert o["companies_total"] == 8  # archived C9 excluded
    assert o["contacted_companies"] == 6  # C1..C6 (C8 only failed, C9 archived)
    assert o["replied_companies"] == 5  # C5's only reply predates September
    assert o["reply_rate"] == 0.8333
    # first-ever outbound in September -> first reply: 30, 120, 300, 4415 (C4), 2880 (C6), 20 (C9)
    assert o["avg_first_reply_minutes"] == 1294.2
    assert o["conversations_open"] == 6
    assert o["deals_open"] == 2 and o["deals_open_value_sar"] == 48000.0
    assert o["deals_won"] == {"count": 1, "value_sar": 33000.0}
    assert o["campaigns_running"] == 1
    assert o["messages_sent"] == 10 and o["messages_received"] == 6
    assert o["opt_outs"] == 1
    assert o["ai_suggestions"] == {
        "accepted": 1,
        "edited": 1,
        "rejected": 1,
        "pending": 1,
        "acceptance_rate": 0.6667,
    }
    assert [(i["intent"], i["count"]) for i in o["top_intents"]] == [
        ("interested", 2),
        ("not_now", 1),
        ("opt_out", 1),
        ("wants_demo", 1),
        ("wants_price", 1),
    ]
    assert o["top_intents"][0]["label_ar"] == "مهتم"


def test_overview_range_shortcut_and_single_day(world: SimpleNamespace) -> None:
    o = get(world.admin_client, "overview", range="7d", to="2026-09-10")
    assert (o["period"]["from_date"], o["period"]["to_date"], o["period"]["days"]) == (
        "2026-09-04",
        "2026-09-10",
        7,
    )
    assert o["messages_sent"] == 10 and o["messages_received"] == 6
    day = get(world.admin_client, "overview", **{"from": "2026-09-06", "to": "2026-09-06"})
    assert day["messages_sent"] == 3 and day["messages_received"] == 2
    assert day["contacted_companies"] == 2 and day["replied_companies"] == 2
    assert day["avg_first_reply_minutes"] == 75.0  # (30 + 120) / 2
    assert day["deals_won"]["count"] == 0 and day["ai_suggestions"]["accepted"] == 1


def test_overview_filters(world: SimpleNamespace) -> None:
    c = world.admin_client
    by_op = sept(c, "overview", owner_user_id=world.op)
    assert (by_op["companies_total"], by_op["contacted_companies"], by_op["replied_companies"]) == (3, 3, 2)
    assert by_op["deals_open"] == 1 and by_op["deals_open_value_sar"] == 15000.0
    assert by_op["deals_won"]["count"] == 0
    w2 = sept(c, "overview", account_id=world.w2)
    assert (w2["messages_sent"], w2["messages_received"], w2["contacted_companies"]) == (2, 1, 2)
    assert w2["avg_first_reply_minutes"] == 2880.0  # C5's conversation started in July
    camp = sept(c, "overview", campaign_id=world.cp1)
    assert camp["companies_total"] == 7  # non-excluded recipients
    assert camp["messages_sent"] == 6 and camp["contacted_companies"] == 6
    assert camp["opt_outs"] == 1 and camp["campaigns_running"] == 1


# --------------------------------------------------------------------------------------------------------
# 2. Funnel
# --------------------------------------------------------------------------------------------------------
def test_funnel_by_audit_class(world: SimpleNamespace) -> None:
    f = sept(world.admin_client, "funnel", group_by="audit_class")
    assert f["unit"] == "company" and f["steps"][0] == "targeted"
    rows = {r["key"]: r for r in f["rows"]}
    assert [r["key"] for r in f["rows"]] == ["A1", "A2", "B", "C", "X"]
    assert steps(rows["A1"]) == [3, 2, 2, 2, 2, 1, 1, 1, 1] and rows["A1"]["lost"] == 0
    assert steps(rows["A2"]) == [1, 1, 1, 1, 1, 1, 1, 0, 0] and rows["A2"]["lost"] == 1  # demo via history
    assert steps(rows["B"]) == [2, 2, 1, 1, 1, 1, 0, 0, 0]
    assert steps(rows["C"]) == [1, 1, 1, 1, 1, 0, 0, 0, 0]
    assert steps(rows["X"]) == [1, 0, 0, 0, 0, 0, 0, 0, 0]  # a failed send is not a send
    total = f["total"]
    assert total["label"] == "الإجمالي"
    assert steps(total) == [8, 6, 5, 5, 5, 3, 2, 1, 1] and total["lost"] == 1
    assert total["conversion_pct"] == {
        "sent": 75.0,
        "delivered": 83.3,
        "read": 100.0,
        "replied": 100.0,
        "interested": 60.0,
        "demo": 66.7,
        "quote": 50.0,
        "won": 100.0,
    }
    assert total["overall_pct"] == 16.7
    assert rows["X"]["conversion_pct"]["delivered"] is None  # nothing sent -> no denominator


def test_funnel_by_city_and_owner(world: SimpleNamespace) -> None:
    c = world.admin_client
    city = {r["label"]: r for r in sept(c, "funnel", group_by="city")["rows"]}
    assert set(city) == {"الرياض", "جدة", "الدمام", "غير محدد"}
    assert steps(city["الرياض"]) == [3, 3, 2, 2, 2, 1, 1, 1, 1]
    assert steps(city["جدة"]) == [2, 2, 2, 2, 2, 2, 1, 0, 0] and city["جدة"]["lost"] == 1
    assert steps(city["الدمام"]) == [2, 1, 1, 1, 1, 0, 0, 0, 0]
    assert city["غير محدد"]["key"] is None and city["غير محدد"]["targeted"] == 1
    owner = {r["key"]: r for r in sept(c, "funnel", group_by="owner")["rows"]}
    assert owner[world.admin]["label"] == "المشرف" and steps(owner[world.admin]) == [
        3,
        2,
        2,
        2,
        2,
        1,
        1,
        1,
        1,
    ]
    assert owner[world.op]["label"] == "مشغل أول" and steps(owner[world.op]) == [3, 3, 2, 2, 2, 2, 1, 0, 0]
    assert owner[None]["label"] == "بلا مسؤول" and steps(owner[None]) == [2, 1, 1, 1, 1, 0, 0, 0, 0]


def test_funnel_by_campaign_and_variant(world: SimpleNamespace) -> None:
    c = world.admin_client
    f = sept(c, "funnel", group_by="campaign")
    assert f["unit"] == "recipient"
    assert [(r["key"], r["label"]) for r in f["rows"]] == [
        (world.cp1, "حملة سبتمبر")
    ]  # July campaign: other period
    assert steps(f["rows"][0]) == [7, 6, 5, 5, 5, 3, 2, 1, 1] and f["rows"][0]["lost"] == 1
    july = get(c, "funnel", group_by="campaign", **{"from": "2026-07-01", "to": "2026-07-31"})
    assert [(r["label"], steps(r)) for r in july["rows"]] == [("حملة يوليو", [1, 1, 1, 1, 0, 0, 0, 0, 0])]
    v = {r["key"]: r for r in sept(c, "funnel", group_by="variant")["rows"]}
    assert v[world.va]["label"] == "افتتاحية · A" and steps(v[world.va]) == [3, 3, 3, 3, 3, 1, 1, 1, 1]
    assert steps(v[world.vb]) == [4, 3, 2, 2, 2, 2, 1, 0, 0] and v[world.vb]["lost"] == 1


# --------------------------------------------------------------------------------------------------------
# 3. Reply heatmap
# --------------------------------------------------------------------------------------------------------
def test_reply_heatmap(world: SimpleNamespace) -> None:
    h = sept(world.admin_client, "reply-heatmap")
    assert len(h["sent"]) == 7 and all(len(row) == 24 for row in h["sent"])
    cells = {
        (d, hr): (h["sent"][d][hr], h["replies"][d][hr])
        for d in range(7)
        for hr in range(24)
        if h["sent"][d][hr]
    }
    assert cells == {
        (0, 10): (2, 2),  # Sunday 10:00: C1, C2 answered
        (0, 11): (1, 0),  # the admin's answer to C1
        (1, 9): (2, 1),  # Monday: C3 answered; C4 only answered the later follow-up
        (1, 13): (1, 0),
        (2, 9): (2, 1),  # Tuesday: C6 (opt-out) answered, C5 not
        (3, 10): (1, 1),  # C9
        (4, 10): (1, 1),  # Thursday follow-up to C4, answered
    }
    assert h["reply_rate"][0][10] == 1.0 and h["reply_rate"][1][9] == 0.5 and h["reply_rate"][5][3] is None
    assert (h["total_sent"], h["total_replies"], h["reply_rate_total"]) == (10, 6, 0.6)
    assert h["best_hours"] == []  # default min_n = 5
    assert h["weekdays_ar"][0] == "الأحد"


def test_reply_heatmap_best_hours_and_filters(world: SimpleNamespace) -> None:
    c = world.admin_client
    best = sept(c, "reply-heatmap", min_n=2)["best_hours"]
    assert [(b["weekday"], b["hour"], b["rate"], b["n"]) for b in best] == [
        (0, 10, 1.0, 2),
        (1, 9, 0.5, 2),
        (2, 9, 0.5, 2),
    ]
    assert best[0]["weekday_ar"] == "الأحد" and best[0]["replies"] == 2
    one = sept(c, "reply-heatmap", min_n=1)["best_hours"]
    assert [(b["weekday"], b["hour"]) for b in one] == [(0, 10), (3, 10), (4, 10), (1, 9), (2, 9)]
    w2 = sept(c, "reply-heatmap", account_id=world.w2)
    assert (w2["total_sent"], w2["total_replies"], w2["sent"][2][9]) == (2, 1, 2)
    camp = sept(c, "reply-heatmap", campaign_id=world.cp1)
    assert (camp["total_sent"], camp["total_replies"]) == (6, 4)


# --------------------------------------------------------------------------------------------------------
# 4-5. Campaigns and templates
# --------------------------------------------------------------------------------------------------------
def test_campaigns_report(world: SimpleNamespace) -> None:
    out = sept(world.admin_client, "campaigns")["campaigns"]
    assert [c["name"] for c in out] == [
        "حملة مسودة",
        "حملة سبتمبر",
    ]  # July campaign launched before the period
    draft, cp1 = out
    assert draft["recipients"] == 0 and draft["sent"] == 0 and draft["reply_rate"] is None
    assert cp1["status"] == "running" and cp1["template_name"] == "افتتاحية"
    assert cp1["counts"] == {
        "replied": 3,
        "delivered": 1,
        "sent": 1,
        "opted_out": 1,
        "excluded": 1,
        "failed": 1,
    }
    assert cp1["recipients"] == 7
    assert (cp1["sent"], cp1["delivered"], cp1["read"], cp1["replied"], cp1["opted_out"], cp1["failed"]) == (
        6,
        5,
        4,
        4,
        1,
        1,
    )
    assert cp1["reply_rate"] == 0.6667 and cp1["opt_out_rate"] == 0.1667
    variants = {v["label"]: v for v in cp1["variants"]}
    assert (variants["A"]["sent"], variants["A"]["replied"], variants["A"]["opted_out"]) == (3, 3, 1)
    assert (variants["B"]["sent"], variants["B"]["replied"], variants["B"]["reply_rate"]) == (3, 1, 0.3333)
    assert cp1["best_variant"] is None  # no variant has 5 sends
    assert cp1["avg_first_reply_minutes"] == 1549.0  # (30 + 120 + 300 + 4415 + 2880) / 5


def test_campaigns_filter_by_id_and_period(world: SimpleNamespace) -> None:
    c = world.admin_client
    only = sept(c, "campaigns", campaign_id=world.cp2)["campaigns"]
    assert [x["name"] for x in only] == ["حملة يوليو"]
    assert only[0]["counts"] == {"read": 1} and only[0]["sent"] == 1 and only[0]["read"] == 1
    summer = get(c, "campaigns", **{"from": "2026-07-01", "to": "2026-07-31"})["campaigns"]
    assert [x["name"] for x in summer] == ["حملة سبتمبر", "حملة يوليو"]  # running campaigns always listed


def test_campaign_best_variant(admin: TestClient) -> None:
    with write_session() as s:
        t = Template(name="تجربة", purpose="opening", body="x")
        s.add(t)
        s.flush()
        va = TemplateVariant(template_id=t.id, label="A", body="a")
        vb = TemplateVariant(template_id=t.id, label="B", body="b")
        vc = TemplateVariant(template_id=t.id, label="C", body="c")
        cp = Campaign(
            name="مقارنة", status="completed", template_id=t.id, launched_at=at("2026-09-02", "09:00")
        )
        s.add_all([va, vb, vc, cp])
        s.flush()
        plan = [(va.id, 5, 2), (vb.id, 6, 1), (vc.id, 2, 2)]  # (variant, sends, replies): C is too small
        n = 0
        for variant, sends, replies in plan:
            for i in range(sends):
                n += 1
                cv = Conversation(wa_jid=f"x{n}@s.whatsapp.net", state="awaiting_reply")
                s.add(cv)
                s.flush()
                m = Message(
                    conversation_id=cv.id,
                    direction="outbound",
                    status="delivered",
                    occurred_at=at("2026-09-02", "10:00") + timedelta(minutes=n),
                    campaign_id=cp.id,
                    template_id=t.id,
                    template_variant_id=variant,
                )
                s.add(m)
                s.flush()
                replied = i < replies
                s.add(
                    CampaignRecipient(
                        campaign_id=cp.id,
                        variant_id=variant,
                        status="replied" if replied else "delivered",
                        message_id=m.id,
                    )
                )
                if replied:
                    s.add(
                        Message(
                            conversation_id=cv.id,
                            direction="inbound",
                            status="read",
                            occurred_at=m.occurred_at + timedelta(minutes=90),
                        )
                    )
        campaign_id = cp.id
    row = get(admin, "campaigns", campaign_id=campaign_id, **SEPT)["campaigns"][0]
    assert row["best_variant"]["label"] == "A" and row["best_variant"]["reply_rate"] == 0.4
    assert (row["sent"], row["replied"], row["avg_first_reply_minutes"]) == (13, 5, 90.0)


def test_templates_report(world: SimpleNamespace) -> None:
    out = {t["name"]: t for t in sept(world.admin_client, "templates")["templates"]}
    assert list(out) == ["افتتاحية", "قالب غير مستخدم", "متابعة"]
    t1 = out["افتتاحية"]
    assert (t1["sent"], t1["replied"], t1["reply_rate"], t1["opted_out"]) == (6, 4, 0.6667, 1)
    variants = {v["label"]: v for v in t1["variants"]}
    assert list(variants) == ["A", "B"]  # no base row: every send used a variant
    assert (variants["A"]["sent"], variants["A"]["replied"], variants["A"]["opted_out"]) == (3, 3, 1)
    assert (variants["B"]["sent"], variants["B"]["replied"]) == (3, 1)  # C4 answered the follow-up instead
    assert variants["A"]["last_used_at"].startswith("2026-09-08T06:05")
    assert variants["B"]["last_used_at"].startswith("2026-09-08T06:00")  # the failed send does not count
    follow = out["متابعة"]
    assert (follow["sent"], follow["replied"], follow["variants"][0]["label"]) == (1, 1, "النص الأساسي")
    unused = out["قالب غير مستخدم"]
    assert (unused["sent"], unused["reply_rate"], unused["last_used_at"]) == (0, None, None)
    july = get(world.admin_client, "templates", **{"from": "2026-07-01", "to": "2026-07-31"})
    t1_july = next(t for t in july["templates"] if t["name"] == "افتتاحية")
    assert t1_july["sent"] == 1 and t1_july["replied"] == 0  # the August conversation came 7 weeks later
    assert t1_july["last_used_at"].startswith("2026-09-08")  # all-time


# --------------------------------------------------------------------------------------------------------
# 6. Activity
# --------------------------------------------------------------------------------------------------------
METRICS = (
    "messages_sent",
    "replies_handled",
    "tasks_completed",
    "calls_logged",
    "activities_total",
    "suggestions_accepted",
    "suggestions_edited",
    "suggestions_rejected",
)


def metrics(row: dict[str, Any]) -> list[Any]:
    return [row[k] for k in METRICS] + [row["shift_hours"]]


def test_activity_by_user(world: SimpleNamespace) -> None:
    a = sept(world.admin_client, "activity", group_by="user")
    rows = {r["key"]: r for r in a["rows"]}
    assert set(rows) == {world.admin, world.op}
    assert rows[world.admin]["user_name"] == "المشرف"
    assert metrics(rows[world.admin]) == [2, 1, 0, 1, 2, 1, 1, 0, 8.0]
    assert metrics(rows[world.op]) == [2, 1, 1, 1, 3, 0, 0, 1, 12.5]  # 4 h of the night shift fall in Sept
    assert metrics(a["total"]) == [4, 2, 1, 2, 5, 1, 1, 1, 20.5]
    only_op = sept(world.admin_client, "activity", group_by="user", owner_user_id=world.op)
    assert [r["key"] for r in only_op["rows"]] == [world.op]


def test_activity_by_shift(world: SimpleNamespace) -> None:
    rows = sept(world.admin_client, "activity", group_by="shift")["rows"]
    assert [(r["user_id"], r["shift_hours"]) for r in rows] == [
        (world.op, 5.0),
        (world.admin, 8.0),
        (world.op, 8.5),
    ]
    night, sunday, monday = rows
    assert metrics(night)[:8] == [0] * 8
    assert metrics(sunday)[:8] == [1, 1, 0, 0, 0, 1, 0, 0]
    assert metrics(monday)[:8] == [1, 1, 0, 1, 1, 0, 0, 1]
    assert sunday["label"] == "المشرف · 2026-09-06 09:00" and sunday["started_at"].startswith(
        "2026-09-06T06:00"
    )


def test_activity_by_day(world: SimpleNamespace) -> None:
    a = sept(world.admin_client, "activity", group_by="day")
    rows = {r["key"]: r for r in a["rows"]}
    assert len(a["rows"]) == 30 and a["rows"][0]["key"] == "2026-09-01"
    assert metrics(rows["2026-09-01"]) == [0, 0, 0, 0, 0, 0, 0, 0, 4.0]
    assert metrics(rows["2026-09-06"]) == [1, 1, 0, 0, 0, 1, 0, 0, 8.0]
    assert metrics(rows["2026-09-07"]) == [1, 1, 0, 1, 1, 0, 1, 1, 8.5]
    assert metrics(rows["2026-09-08"]) == [0, 0, 1, 1, 2, 0, 0, 0, 0.0]
    assert metrics(a["total"]) == [4, 2, 1, 2, 5, 1, 1, 1, 20.5]


# --------------------------------------------------------------------------------------------------------
# 7. Pipeline
# --------------------------------------------------------------------------------------------------------
def test_pipeline_report(world: SimpleNamespace) -> None:
    p = sept(world.admin_client, "pipeline")
    assert p["pipeline_name"] == "المبيعات"
    stages = {s["name"]: (s["count"], s["value_sar"], s["weighted_sar"]) for s in p["stages"]}
    assert stages["تم التواصل"] == (1, 15000.0, 1500.0)
    assert stages["عرض/ديمو"] == (1, 33000.0, 19800.0)
    assert stages["مكسوبة"] == (1, 33000.0, 33000.0)
    assert stages["مفقودة"] == (1, 15000.0, 0.0)
    assert stages["جديد"] == (0, 0.0, 0.0)
    assert p["open"] == {"count": 2, "value_sar": 48000.0} and p["open_weighted_sar"] == 21300.0
    assert p["won"] == {"count": 1, "value_sar": 33000.0} and p["lost"] == {"count": 1, "value_sar": 15000.0}
    assert p["win_rate"] == 0.5
    assert [(m["month"], m["won_count"], m["lost_count"]) for m in p["by_month"]] == [
        ("2026-04", 0, 0),
        ("2026-05", 1, 0),
        ("2026-06", 0, 1),
        ("2026-07", 0, 0),
        ("2026-08", 0, 0),
        ("2026-09", 1, 1),
    ]
    assert p["by_month"][1]["won_value_sar"] == 14900.0
    assert p["lost_reasons"] == [{"reason": "السعر مرتفع", "count": 1, "value_sar": 15000.0}]
    assert p["avg_days_to_win"] == 13.2  # 7 Sep 11:00 -> 20 Sep 15:00
    assert p["forecast"]["total"]["count"] == 1 and p["forecast"]["unscheduled"]["count"] == 1
    summer = get(world.admin_client, "pipeline", **{"from": "2026-06-01", "to": "2026-06-30"})
    assert summer["lost_reasons"] == [{"reason": "غير محدد", "count": 1, "value_sar": 15000.0}]


def test_pipeline_owner_filter(world: SimpleNamespace) -> None:
    p = sept(world.admin_client, "pipeline", owner_user_id=world.admin)
    assert p["open"] == {"count": 1, "value_sar": 33000.0}
    assert p["won"]["count"] == 1 and p["lost"]["count"] == 0 and p["win_rate"] == 1.0
    assert p["forecast"]["total"]["count"] == 1 and p["forecast"]["unscheduled"]["count"] == 0


# --------------------------------------------------------------------------------------------------------
# 8. Response times
# --------------------------------------------------------------------------------------------------------
def buckets(dist: dict[str, Any]) -> dict[str, int]:
    return {b["key"]: b["count"] for b in dist["buckets"]}


def test_response_times(world: SimpleNamespace) -> None:
    r = sept(world.admin_client, "response-times")
    first = r["first_reply"]
    assert (first["count"], first["unanswered"]) == (6, 0)
    assert (first["avg_minutes"], first["median_minutes"]) == (1294.2, 210.0)
    assert buckets(first) == {"lt_1h": 2, "1_4h": 1, "4_24h": 1, "1_3d": 1, "gt_3d": 1}
    op = r["operator_reply"]
    assert (op["count"], op["unanswered"]) == (2, 4)  # C1 in 30 min, C2 in 25 h; C3, C4, C6, C9 waiting
    assert (op["avg_minutes"], op["median_minutes"]) == (765.0, 765.0)
    assert buckets(op) == {"lt_1h": 1, "1_4h": 0, "4_24h": 0, "1_3d": 1, "gt_3d": 0}
    assert first["buckets"][0]["label_ar"] == "أقل من ساعة"


def test_response_times_filters(world: SimpleNamespace) -> None:
    c = world.admin_client
    camp = sept(c, "response-times", campaign_id=world.cp1)["first_reply"]
    assert (camp["count"], camp["unanswered"], camp["avg_minutes"]) == (5, 1, 1549.0)
    w2 = sept(c, "response-times", account_id=world.w2)
    assert (w2["first_reply"]["count"], w2["first_reply"]["avg_minutes"]) == (1, 2880.0)
    assert (w2["operator_reply"]["count"], w2["operator_reply"]["unanswered"]) == (0, 1)


# --------------------------------------------------------------------------------------------------------
# Empty period, CSV, query count
# --------------------------------------------------------------------------------------------------------
def test_empty_period(world: SimpleNamespace) -> None:
    c = world.admin_client
    jan = {"from": "2026-01-01", "to": "2026-01-31"}
    o = get(c, "overview", **jan)
    assert (
        o["companies_total"],
        o["contacted_companies"],
        o["reply_rate"],
        o["avg_first_reply_minutes"],
    ) == (
        8,
        0,
        None,
        None,
    )
    assert (o["messages_sent"], o["deals_won"]["count"], o["opt_outs"], o["top_intents"]) == (0, 0, 0, [])
    h = get(c, "reply-heatmap", **jan)
    assert h["total_sent"] == 0 and h["best_hours"] == [] and h["reply_rate"][0][0] is None
    f = get(c, "funnel", **jan)
    assert steps(f["total"])[:2] == [8, 0] and f["total"]["conversion_pct"]["sent"] == 0.0
    assert f["total"]["conversion_pct"]["delivered"] is None
    rt = get(c, "response-times", **jan)
    assert rt["first_reply"] == {
        "count": 0,
        "unanswered": 0,
        "avg_minutes": None,
        "median_minutes": None,
        "buckets": rt["first_reply"]["buckets"],
    }
    assert get(c, "campaigns", **jan)["campaigns"][0]["name"] == "حملة سبتمبر"  # still running
    assert all(r["messages_sent"] == 0 for r in get(c, "activity", group_by="day", **jan)["rows"])
    p = get(c, "pipeline", **jan)
    assert p["won"]["count"] == 0 and p["win_rate"] is None and p["avg_days_to_win"] is None


def read_csv(response: Any) -> list[list[str]]:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/csv")
    assert response.content.startswith(b"\xef\xbb\xbf")
    assert "attachment" in response.headers["content-disposition"]
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))


def test_csv_overview_and_funnel(world: SimpleNamespace) -> None:
    c = world.admin_client
    rows = read_csv(c.get("/api/reports/overview", params={**SEPT, "format": "csv"}))
    assert rows[0] == ["المؤشر", "المفتاح", "القيمة"]
    values = {r[1]: r[2] for r in rows[1:]}
    assert values["companies_total"] == "8" and values["reply_rate"] == "0.8333"
    assert values["intent.interested"] == "2"
    r = c.get("/api/reports/funnel", params={**SEPT, "group_by": "audit_class", "format": "csv"})
    assert "report_funnel-audit_class_2026-09-01_2026-09-30.csv" in r.headers["content-disposition"]
    rows = read_csv(r)
    assert rows[0][:3] == ["المجموعة", "المستهدفون", "أُرسل"] and len(rows[0]) == 1 + 9 + 1 + 8
    assert [r[0] for r in rows[1:]] == ["A1", "A2", "B", "C", "X", "الإجمالي"]
    assert rows[-1][1:11] == ["8", "6", "5", "5", "5", "3", "2", "1", "1", "1"]


def test_csv_every_report(world: SimpleNamespace) -> None:
    c = world.admin_client
    expected_rows = {"reply-heatmap": 1 + 168, "activity": 1 + 2 + 1, "response-times": 1 + 2 * 8}
    for path in ENDPOINTS:
        rows = read_csv(c.get(f"/api/reports/{path}", params={**SEPT, "format": "csv"}))
        assert len(rows) >= 2, path
        assert len({len(r) for r in rows}) == 1, path  # rectangular
        if path in expected_rows:
            assert len(rows) == expected_rows[path], path
    heat = read_csv(c.get("/api/reports/reply-heatmap", params={**SEPT, "format": "csv"}))
    sunday_10 = next(r for r in heat if r[1] == "0" and r[2] == "10")
    assert sunday_10 == ["الأحد", "0", "10", "2", "2", "1.0"]


def test_query_count_does_not_grow_with_rows(world: SimpleNamespace) -> None:
    """Reports issue a fixed number of statements: more companies and messages, same query count.

    Counted on the report session's own connection, so background loops of the app cannot interfere."""

    from app.reports import service as reports

    engine = db_session.get_engine()

    def run() -> int:
        n = 0
        with db_session.read_session() as sess:
            mine = sess.connection()

            def count(conn: Any, *_: Any) -> None:
                nonlocal n
                if conn is mine:
                    n += 1

            event.listen(engine, "before_cursor_execute", count)
            try:
                f = reports.Filters(reports.make_period(date(2026, 9, 1), date(2026, 9, 30)))
                reports.overview(sess, f)
                reports.funnel(sess, f, "city")
                reports.funnel(sess, f, "variant")
                reports.heatmap(sess, f)
                reports.campaigns(sess, f)
                reports.templates(sess, f)
                reports.activity(sess, f, "user")
                reports.activity(sess, f, "day")
                reports.pipeline(sess, f)
                reports.response_times(sess, f)
            finally:
                event.remove(engine, "before_cursor_execute", count)
        return n

    before = run()
    with write_session() as s:
        for i in range(40):
            co = Company(name=f"إضافية {i}", name_normalized=f"اضافيه {i}", city="الرياض", audit_class="B")
            s.add(co)
            s.flush()
            cv = Conversation(company_id=co.id, wa_jid=f"extra{i}@s.whatsapp.net", wa_account_id=world.w1)
            s.add(cv)
            s.flush()
            s.add(
                Message(
                    conversation_id=cv.id,
                    direction="outbound",
                    status="read",
                    occurred_at=at("2026-09-14", "10:00") + timedelta(minutes=i),
                    sent_by_user_id=world.op,
                )
            )
            if i % 2:
                s.add(
                    Message(
                        conversation_id=cv.id,
                        direction="inbound",
                        status="read",
                        occurred_at=at("2026-09-14", "12:00") + timedelta(minutes=i),
                    )
                )
    assert run() == before
    o = sept(world.admin_client, "overview")
    assert (o["companies_total"], o["contacted_companies"], o["replied_companies"]) == (48, 46, 25)
