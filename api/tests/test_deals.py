"""pipelines, products, deals (moves, won/lost, board, forecast)."""

from __future__ import annotations

from datetime import date

from dateutil.relativedelta import relativedelta
from fastapi.testclient import TestClient

from app.core.time import riyadh_today
from app.db.session import write_session
from app.models import Product
from app.services import pipelines
from tests.conftest import err
from tests.helpers import company, contact, deal, pipeline, stage

EXPECTED_STAGES = [
    ("جديد", 5, False, False),
    ("تم التواصل", 10, False, False),
    ("رد مهتم", 25, False, False),
    ("تأهيل", 40, False, False),
    ("عرض/ديمو", 60, False, False),
    ("عرض سعر", 75, False, False),
    ("تفاوض", 85, False, False),
    ("مكسوبة", 100, True, False),
    ("مفقودة", 0, False, True),
]


def test_default_pipeline_seeded_in_order(admin: TestClient) -> None:
    pipes = admin.get("/api/pipelines").json()
    assert len(pipes) == 1 and pipes[0]["name"] == "المبيعات" and pipes[0]["is_default"]
    got = [(s["name"], s["probability"], s["is_won"], s["is_lost"]) for s in pipes[0]["stages"]]
    assert got == EXPECTED_STAGES
    assert [s["sort_order"] for s in pipes[0]["stages"]] == list(range(9))


def test_products_catalogue_and_startup_correction(admin: TestClient) -> None:
    products = {p["plan"]: p for p in admin.get("/api/products").json()}
    assert (products["basic"]["monthly_sar"], products["basic"]["annual_sar"]) == (1250.0, 15000.0)
    assert (products["professional"]["monthly_sar"], products["professional"]["annual_sar"]) == (
        2750.0,
        33000.0,
    )
    assert products["enterprise"]["monthly_sar"] is None and products["enterprise"]["annual_sar"] is None
    assert products["enterprise"]["limits_json"]["price_label_ar"] == "حسب الطلب"
    basic = products["basic"]["limits_json"]
    assert basic["billing"] == "annual" and basic["monthly_is_annual_equivalent"] is True
    assert (basic["active_units"], basic["users"], basic["rental_units"], basic["storage_gb"]) == (
        100,
        10,
        50,
        500,
    )
    assert products["professional"]["limits_json"]["maintenance_requests_per_month"] == 400
    # a wrong row (e.g. the monthly price stored as the annual one) is corrected by the startup check
    with write_session() as s:
        row = s.query(Product).filter_by(plan="professional").one()
        row.annual_sar = 2750.0
        row.limits_json = {"users": 99}
    with write_session() as s:
        assert pipelines.ensure_products(s) == ["professional"]
        assert pipelines.ensure_products(s) == []
    fixed = {p["plan"]: p for p in admin.get("/api/products").json()}["professional"]
    assert fixed["annual_sar"] == 33000.0 and fixed["limits_json"]["users"] == 20


def test_pipeline_admin_crud_reorder_and_rename(admin: TestClient, operator: TestClient) -> None:
    assert operator.post("/api/pipelines", json={"name": "شراكات"}).status_code == 403
    r = admin.post(
        "/api/pipelines",
        json={
            "name": "شراكات",
            "stages": [{"name": "أ", "probability": 10}, {"name": "ب", "probability": 50}],
        },
    )
    assert r.status_code == 201, r.text
    p = r.json()
    assert [s["name"] for s in p["stages"]] == ["أ", "ب"] and p["is_default"] is False
    r = admin.post(f"/api/pipelines/{p['id']}/stages", json={"name": "ج", "probability": 70})
    assert [s["name"] for s in r.json()["stages"]] == ["أ", "ب", "ج"]
    ids = [s["id"] for s in r.json()["stages"]]
    r = admin.post(f"/api/pipelines/{p['id']}/stages/reorder", json={"stage_ids": list(reversed(ids))})
    assert [s["name"] for s in r.json()["stages"]] == ["ج", "ب", "أ"]
    assert (
        err(admin.post(f"/api/pipelines/{p['id']}/stages/reorder", json={"stage_ids": ids[:2]}))
        == "invalid_order"
    )
    r = admin.patch(f"/api/pipelines/{p['id']}/stages/{ids[0]}", json={"name": "أول", "probability": 15})
    renamed = next(s for s in r.json()["stages"] if s["id"] == ids[0])
    assert renamed["name"] == "أول" and renamed["probability"] == 15
    assert err(
        admin.patch(f"/api/pipelines/{p['id']}/stages/{ids[0]}", json={"is_won": True, "is_lost": True})
    ) == ("invalid_stage")
    r = admin.patch(f"/api/pipelines/{p['id']}", json={"is_default": True})
    assert r.json()["is_default"] is True
    assert sum(x["is_default"] for x in admin.get("/api/pipelines").json()) == 1
    c = company(admin)
    deal(admin, c["id"], pipeline_id=p["id"])
    assert err(admin.delete(f"/api/pipelines/{p['id']}")) == "has_deals"
    assert err(admin.delete(f"/api/pipelines/{p['id']}/stages/{r.json()['stages'][0]['id']}")) == "has_deals"
    assert admin.delete(f"/api/pipelines/{p['id']}/stages/{ids[1]}").status_code == 200


def test_deal_defaults_title_stage_probability_and_value(admin: TestClient) -> None:
    c = company(admin, name="شركة الإعمار")
    d = deal(admin, c["id"], plan="professional")
    assert d["title"] == "اشتراك معمار — شركة الإعمار"
    assert d["stage_name"] == "جديد" and d["probability"] == 5 and d["status"] == "open"
    assert d["value_sar"] == 33000.0 and d["weighted_value_sar"] == round(33000 * 0.05, 2)
    assert d["owner_name"] == "المشرف" and d["company_name"] == "شركة الإعمار"
    assert admin.get(f"/api/companies/{c['id']}").json()["lifecycle_stage"] == "opportunity"
    acts = admin.get(f"/api/activities?deal_id={d['id']}").json()["items"]
    assert [a["kind"] for a in acts] == ["stage_change"]


def test_deal_value_for_trial_enterprise_and_overrides(admin: TestClient) -> None:
    c = company(admin)
    assert deal(admin, c["id"], plan="basic")["value_sar"] == 15000.0
    assert deal(admin, c["id"], plan="trial")["value_sar"] == 3 * 1250.0
    assert deal(admin, c["id"], plan="trial", trial_base_plan="professional")["value_sar"] == 3 * 2750.0
    assert deal(admin, c["id"], plan="enterprise")["value_sar"] is None
    custom = deal(admin, c["id"], plan="basic", value_sar=15000, probability=33)
    assert custom["value_sar"] == 15000 and custom["probability"] == 33
    r = admin.patch(f"/api/deals/{custom['id']}", json={"plan": "professional"})
    assert r.json()["value_sar"] == 33000.0 and r.json()["plan"] == "professional"
    r = admin.patch(
        f"/api/deals/{custom['id']}", json={"value_sar": 25000, "expected_close_on": "2026-12-15"}
    )
    assert r.json()["value_sar"] == 25000 and r.json()["expected_close_on"] == "2026-12-15"


def test_deal_validation(admin: TestClient) -> None:
    c1, c2 = company(admin, name="أ"), company(admin, name="ب")
    other = contact(admin, company_id=c2["id"])
    assert err(
        admin.post("/api/deals", json={"company_id": c1["id"], "primary_contact_id": other["id"]})
    ) == ("contact_company_mismatch")
    assert err(admin.post("/api/deals", json={"company_id": "nope"})) == "invalid_company"
    assert err(admin.post("/api/deals", json={"company_id": c1["id"], "plan": "gold"})) == "validation"
    assert admin.get("/api/deals/NOPE").status_code == 404


def test_move_records_stage_change_activity_and_audit(admin: TestClient) -> None:
    c = company(admin)
    d = deal(admin, c["id"], plan="basic")
    target = stage(admin, "عرض سعر")
    r = admin.post(f"/api/deals/{d['id']}/move", json={"stage_id": target["id"]})
    assert r.status_code == 200 and r.json()["stage_name"] == "عرض سعر" and r.json()["probability"] == 75
    acts = admin.get(f"/api/activities?deal_id={d['id']}&kind=stage_change").json()["items"]
    assert (
        acts[0]["payload_json"]["from_stage"] == "جديد" and acts[0]["payload_json"]["to_stage"] == "عرض سعر"
    )
    assert acts[0]["actor_name"] == "المشرف"
    audit_rows = admin.get(f"/api/audit?entity_type=deal&entity_id={d['id']}").json()["items"]
    move = next(a for a in audit_rows if a["action"] == "deal.move")
    assert move["after_json"]["probability"] == 75 and move["before_json"]["probability"] == 5
    assert err(admin.post(f"/api/deals/{d['id']}/move", json={"stage_id": "nope"})) == "invalid_stage"


def test_won_sets_customer_lifecycle(admin: TestClient) -> None:
    c = company(admin)
    d = deal(admin, c["id"], plan="professional")
    r = admin.post(f"/api/deals/{d['id']}/won")
    assert r.status_code == 200
    won = r.json()
    assert (
        won["status"] == "won"
        and won["won_at"]
        and won["probability"] == 100
        and won["stage_name"] == "مكسوبة"
    )
    assert admin.get(f"/api/companies/{c['id']}").json()["lifecycle_stage"] == "customer"
    # moving into the won stage behaves the same
    d2 = deal(admin, company(admin, name="ثانية")["id"])
    r = admin.post(f"/api/deals/{d2['id']}/move", json={"stage_id": stage(admin, "مكسوبة")["id"]})
    assert r.json()["status"] == "won"


def test_lost_changes_lifecycle_only_without_other_open_deals(admin: TestClient) -> None:
    c = company(admin)
    d1, d2 = deal(admin, c["id"]), deal(admin, c["id"])
    assert err(admin.post(f"/api/deals/{d1['id']}/lost", json={"lost_reason": "  "})) == "validation"
    r = admin.post(f"/api/deals/{d1['id']}/lost", json={"lost_reason": "السعر"})
    assert (
        r.json()["status"] == "lost"
        and r.json()["lost_reason"] == "السعر"
        and r.json()["stage_name"] == "مفقودة"
    )
    assert admin.get(f"/api/companies/{c['id']}").json()["lifecycle_stage"] == "opportunity"
    admin.post(f"/api/deals/{d2['id']}/lost", json={"lost_reason": "لا ميزانية"})
    assert admin.get(f"/api/companies/{c['id']}").json()["lifecycle_stage"] == "lost"
    # reopening a lost deal brings the company back to opportunity
    admin.post(f"/api/deals/{d2['id']}/move", json={"stage_id": stage(admin, "تأهيل")["id"]})
    assert admin.get(f"/api/companies/{c['id']}").json()["lifecycle_stage"] == "opportunity"


def test_board_stages_and_totals(admin: TestClient) -> None:
    c = company(admin)
    a = deal(admin, c["id"], value_sar=10000)
    b = deal(admin, c["id"], value_sar=20000, stage_id=stage(admin, "تفاوض")["id"])
    w = deal(admin, c["id"], value_sar=5000)
    admin.post(f"/api/deals/{w['id']}/won")
    board = admin.get("/api/deals/board").json()
    by_name = {col["stage"]["name"]: col for col in board["stages"]}
    assert [col["stage"]["name"] for col in board["stages"]] == [s[0] for s in EXPECTED_STAGES]
    assert [d["id"] for d in by_name["جديد"]["deals"]] == [a["id"]]
    assert by_name["تفاوض"]["count"] == 1 and by_name["تفاوض"]["weighted_value_sar"] == 17000.0
    assert by_name["مكسوبة"]["total_value_sar"] == 5000.0
    t = board["totals"]
    assert t["count"] == 3 and t["open_count"] == 2 and t["open_value_sar"] == 30000.0
    assert t["weighted_value_sar"] == round(10000 * 0.05 + 20000 * 0.85, 2)
    assert b["id"] in [d["id"] for d in by_name["تفاوض"]["deals"]]


def test_forecast_weighted_sums_by_month(admin: TestClient) -> None:
    c = company(admin)
    first = riyadh_today().replace(day=1)
    this_month, next_month = first + relativedelta(days=3), first + relativedelta(months=1, days=9)
    deal(admin, c["id"], value_sar=10000, probability=50, expected_close_on=this_month.isoformat())
    deal(admin, c["id"], value_sar=4000, probability=25, expected_close_on=this_month.isoformat())
    deal(admin, c["id"], value_sar=20000, probability=10, expected_close_on=next_month.isoformat())
    deal(
        admin,
        c["id"],
        value_sar=99999,
        probability=90,
        expected_close_on=(first + relativedelta(months=5)).isoformat(),
    )
    deal(
        admin,
        c["id"],
        value_sar=3000,
        probability=40,
        expected_close_on=(first - relativedelta(days=1)).isoformat(),
    )
    deal(admin, c["id"], value_sar=1000, probability=100)
    won = deal(admin, c["id"], value_sar=7777, probability=60, expected_close_on=this_month.isoformat())
    admin.post(f"/api/deals/{won['id']}/won")
    f = admin.get("/api/deals/forecast?months=3").json()
    assert [m["month"] for m in f["months"]] == [
        (first + relativedelta(months=i)).strftime("%Y-%m") for i in range(3)
    ]
    m0, m1, m2 = f["months"]
    assert (m0["count"], m0["value_sar"], m0["weighted_sar"]) == (2, 14000.0, 5000 + 1000.0)
    assert (m1["count"], m1["value_sar"], m1["weighted_sar"]) == (1, 20000.0, 2000.0)
    assert m2["count"] == 0 and m2["weighted_sar"] == 0
    assert f["total"] == {"count": 3, "value_sar": 34000.0, "weighted_sar": 8000.0}
    assert f["overdue"] == {"count": 1, "value_sar": 3000.0, "weighted_sar": 1200.0}
    assert f["unscheduled"]["count"] == 1 and f["unscheduled"]["weighted_sar"] == 1000.0
    assert admin.get("/api/deals/forecast?months=0").status_code == 422


def test_deal_list_filters(admin: TestClient) -> None:
    c1, c2 = company(admin, name="مؤسسة النخيل"), company(admin, name="شركة البحر")
    d1 = deal(admin, c1["id"], plan="basic")
    d2 = deal(admin, c2["id"], plan="professional")
    admin.post(f"/api/deals/{d2['id']}/won")

    def ids(query: str) -> set[str]:
        r = admin.get(f"/api/deals?{query}")
        assert r.status_code == 200, r.text
        return {d["id"] for d in r.json()["items"]}

    assert ids("status=open") == {d1["id"]} and ids("status=won") == {d2["id"]}
    assert ids("plan=professional") == {d2["id"]} and ids("plan=basic,professional") == {d1["id"], d2["id"]}
    assert ids("q=النخيل") == {d1["id"]} and ids(f"company_id={c2['id']}") == {d2["id"]}
    assert ids(f"stage_id={stage(admin, 'جديد')['id']}") == {d1["id"]}
    assert admin.get("/api/deals?status=bogus").status_code == 422


def test_delete_deal_cascades_quotes_and_notes(admin: TestClient) -> None:
    c = company(admin)
    d = deal(admin, c["id"], plan="basic")
    q = admin.post("/api/quotes", json={"deal_id": d["id"]}).json()
    n = admin.post(
        "/api/notes", json={"entity_type": "deal", "entity_id": d["id"], "body_md": "ملاحظة"}
    ).json()
    assert admin.delete(f"/api/deals/{d['id']}").status_code == 204
    assert admin.get(f"/api/quotes/{q['id']}").status_code == 404
    assert admin.get(f"/api/notes/{n['id']}").status_code == 404
    assert pipeline(admin)["id"]
    assert date.fromisoformat(q["issued_on"]) == riyadh_today()


def test_last_pipeline_cannot_be_deleted_and_unknown_pipeline(admin: TestClient) -> None:
    only = pipeline(admin)
    assert err(admin.delete(f"/api/pipelines/{only['id']}")) == "last_pipeline"
    assert admin.get("/api/pipelines/NOPE").status_code == 404
    assert err(
        admin.post("/api/deals", json={"company_id": company(admin)["id"], "pipeline_id": "NOPE"})
    ) == ("invalid_pipeline")
    board = admin.get(f"/api/deals/board?pipeline_id={only['id']}").json()
    assert board["pipeline"]["id"] == only["id"] and board["totals"]["count"] == 0
