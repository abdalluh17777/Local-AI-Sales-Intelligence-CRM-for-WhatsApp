"""Company picker for the campaign audience: ``POST /api/companies/brief`` and hand-picked audiences.

The audience step lists companies with the grid's filters and lets the operator tick them; «select all
results» and restoring a saved selection need every matching company (or the companies of a list of ids) in
one call, so the brief endpoint takes the grid's filters in a body. It must agree with ``GET /api/companies``
row for row: one filter definition (``app.services.companies.filter_companies``) serves the grid, the
exports, the brief rows and the campaign audience.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.db.session import write_session
from app.schemas.crm import MAX_BRIEFS
from tests.conftest import err


def _seed(admin: TestClient) -> dict[str, dict[str, Any]]:
    tag = admin.post("/api/tags", json={"name": "دفعة اختبار"}).json()
    specs = [
        ("ريحان", "الرياض", "A1", 90, [tag["id"]]),
        ("باحة", "جدة", "B", 60, []),
        ("سنام", "الرياض", "A2", 75, [tag["id"]]),
        ("الأفق", "الدمام", "A1", 82, []),
        ("ركائز", "الرياض", "C", 40, []),
        ("مؤرشفة", "الرياض", "A1", 95, []),
    ]
    out = {}
    for name, city, cls, score, tag_ids in specs:
        body = {"name": f"شركة {name}", "city": city, "audit_class": cls, "fit_score": score}
        out[name] = admin.post("/api/companies", json={**body, "tag_ids": tag_ids}).json()
    admin.post(f"/api/companies/{out['مؤرشفة']['id']}/archive")
    out["_tag"] = tag
    return out


def _grid_ids(admin: TestClient, **params: Any) -> list[str]:
    page = admin.get("/api/companies", params={"page_size": 200, "sort": "-fit_score", **params}).json()
    return [c["id"] for c in page["items"]]


def _brief(admin: TestClient, **body: Any) -> dict[str, Any]:
    r = admin.post("/api/companies/brief", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_brief_matches_the_grid_for_the_same_filters(admin: TestClient) -> None:
    seeded = _seed(admin)
    tag_id = seeded["_tag"]["id"]
    cases: list[dict[str, Any]] = [
        {},
        {"audit_class": ["A1"]},
        {"city": ["الرياض"]},
        {"audit_class": ["A1", "A2"], "city": ["الرياض"]},
        {"tag": [tag_id]},
        {"min_score": 70},
        {"q": "شركة ر"},
        {"is_archived": True},
    ]
    for flt in cases:
        brief = _brief(admin, **flt)
        assert [c["id"] for c in brief["items"]] == _grid_ids(admin, **flt), flt
        assert brief["total"] == len(brief["items"])


def test_brief_rows_are_light_and_carry_the_grid_columns(admin: TestClient) -> None:
    company = admin.post(
        "/api/companies",
        json={
            "name": "شركة الصف الخفيف",
            "city": "مكة",
            "audit_class": "B",
            "fit_score": 55,
            "research_json": {"_last_contact_at": "2026-10-01T09:30:00+03:00", "notes": "x" * 5000},
        },
    ).json()
    [row] = _brief(admin, ids=[company["id"]])["items"]
    assert row == {
        "id": company["id"],
        "name": "شركة الصف الخفيف",
        "city": "مكة",
        "audit_class": "B",
        "fit_score": 55.0,
        "lifecycle_stage": "lead",
        "is_archived": False,
        "last_contact_at": "2026-10-01T09:30:00+03:00",
    }


@pytest.mark.parametrize(
    ("research", "expected"),
    [
        ({"last_contact_at": "2026-09-30T08:00:00+03:00"}, "2026-09-30T08:00:00+03:00"),
        ({"_last_contact_at": "", "last_contact_at": "2026-09-29T08:00:00Z"}, "2026-09-29T08:00:00Z"),
        ({"_last_contact_at": "ليس تاريخاً"}, None),
        ({"_last_contact_at": 5}, None),
        ({}, None),
        (None, None),
    ],
)
def test_brief_last_contact_reads_like_the_grid(admin: TestClient, research: Any, expected: Any) -> None:
    company = admin.post("/api/companies", json={"name": "شركة آخر تواصل", "research_json": research}).json()
    [row] = _brief(admin, ids=[company["id"]])["items"]
    grid = admin.get(f"/api/companies/{company['id']}").json()
    assert row["last_contact_at"] == expected == grid["last_contact_at"]


def test_brief_survives_a_malformed_research_value(admin: TestClient) -> None:
    company = admin.post("/api/companies", json={"name": "شركة بيانات تالفة"}).json()
    with write_session() as s:
        broken = text("UPDATE companies SET research_json = 'not json' WHERE id = :id")
        s.execute(broken, {"id": company["id"]})
    [row] = _brief(admin, ids=[company["id"]])["items"]
    assert row["id"] == company["id"] and row["last_contact_at"] is None


def test_brief_by_ids_restores_a_selection(admin: TestClient) -> None:
    seeded = _seed(admin)
    picked = [seeded["باحة"]["id"], seeded["ريحان"]["id"], seeded["مؤرشفة"]["id"]]
    # default: active companies only (the archived one is left out)
    assert {c["id"] for c in _brief(admin, ids=picked)["items"]} == set(picked[:2])
    # is_archived null = both, as a saved selection is restored
    assert {c["id"] for c in _brief(admin, ids=picked, is_archived=None)["items"]} == set(picked)
    # ids and filters combine
    assert [c["id"] for c in _brief(admin, ids=picked, audit_class=["A1"])["items"]] == [
        seeded["ريحان"]["id"]
    ]
    # an empty list selects nothing (never «everything»)
    assert _brief(admin, ids=[]) == {"items": [], "total": 0}
    assert _brief(admin, ids=["no-such-company"]) == {"items": [], "total": 0}


def test_brief_sort_and_limits(admin: TestClient) -> None:
    seeded = _seed(admin)
    names = [c["name"] for c in _brief(admin, sort="name")["items"]]
    assert names == sorted(names)
    assert _brief(admin, sort="-fit_score")["items"][0]["id"] == seeded["ريحان"]["id"]
    r = admin.post("/api/companies/brief", json={"sort": "research_json"})
    assert r.status_code == 422 and err(r) == "invalid_sort"
    r = admin.post("/api/companies/brief", json={"ids": [f"c{i}" for i in range(MAX_BRIEFS + 1)]})
    assert r.status_code == 422


def test_brief_is_open_to_operators(operator: TestClient) -> None:
    assert operator.post("/api/companies/brief", json={}).status_code == 200


def test_brief_requires_login(client: TestClient) -> None:
    assert client.post("/api/companies/brief", json={}).status_code == 401


@pytest.mark.parametrize("with_filter", [False, True])
def test_audience_keeps_the_picked_companies_in_order(admin: TestClient, with_filter: bool) -> None:
    seeded = _seed(admin)
    picked = [seeded["سنام"]["id"], seeded["ريحان"]["id"], seeded["باحة"]["id"], seeded["الأفق"]["id"]]
    cid = admin.post("/api/campaigns", json={"name": "حملة الاختيار اليدوي"}).json()["id"]
    flt: dict[str, Any] = {"company_ids": picked}
    if with_filter:
        flt["audit_class"] = ["A1", "A2"]
    r = admin.post(f"/api/campaigns/{cid}/audience", json={"filter": flt})
    assert r.status_code == 200, r.text
    recipients = admin.get(f"/api/campaigns/{cid}/recipients", params={"page_size": 200}).json()["items"]
    expected = [i for i in picked if not with_filter or i != seeded["باحة"]["id"]]
    assert sorted(x["company_id"] for x in recipients) == sorted(expected)
    assert r.json()["total"] == len(expected)
    saved = admin.get(f"/api/campaigns/{cid}").json()["audience_filter_json"]
    assert saved["company_ids"] == picked


@pytest.mark.parametrize("with_filter", [False, True])
def test_audience_keeps_a_picked_archived_company_either_way(admin: TestClient, with_filter: bool) -> None:
    """Hand-picked ids are exactly those companies (archived ones too, as in the exports), with or without
    filters next to them."""

    seeded = _seed(admin)
    picked = [seeded["مؤرشفة"]["id"], seeded["ريحان"]["id"]]
    cid = admin.post("/api/campaigns", json={"name": "حملة مع مؤرشفة"}).json()["id"]
    flt: dict[str, Any] = {"company_ids": picked}
    if with_filter:
        flt["audit_class"] = ["A1"]
    assert admin.post(f"/api/campaigns/{cid}/audience", json={"filter": flt}).json()["total"] == 2


def test_facets_list_every_city(admin: TestClient) -> None:
    for i in range(30):
        admin.post("/api/companies", json={"name": f"شركة المدينة {i}", "city": f"مدينة {i:02d}"})
    cities = {f["value"] for f in admin.get("/api/companies/facets").json()["cities"]}
    assert {f"مدينة {i:02d}" for i in range(30)} <= cities
