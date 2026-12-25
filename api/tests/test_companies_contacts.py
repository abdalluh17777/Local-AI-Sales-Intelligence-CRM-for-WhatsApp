"""Companies and contacts: CRUD, filters, archive, FTS with Arabic variants, channels, opt-out, audit."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient

from app.db.session import write_session
from app.models import Blocklist, Conversation, Deal
from tests.conftest import err


def company(client: TestClient, **fields: Any) -> dict[str, Any]:
    r = client.post("/api/companies", json={"name": "شركة اختبار", **fields})
    assert r.status_code == 201, r.text
    return r.json()


def contact(client: TestClient, **fields: Any) -> dict[str, Any]:
    r = client.post("/api/contacts", json={"full_name": "محمد أحمد", **fields})
    assert r.status_code == 201, r.text
    return r.json()


# ---- companies ---------------------------------------------------------------------------------------------
def test_company_create_detail_and_audit(admin: TestClient) -> None:
    research = {"المشروع/الحالة": "مجمع سكني", "المخاطر قبل التواصل": "لا يوجد", "نوع الجهة": "مطور"}
    c = company(
        admin,
        name="  شركة الإعمار العقارية ",
        city="الرياض",
        audit_class="A1",
        fit_score=87,
        research_json=research,
        website="example.com",
        general_email="Sales@Example.com",
    )
    assert c["name"] == "شركة الإعمار العقارية" and c["name_normalized"] == "شركة الاعمار العقارية"
    assert c["lifecycle_stage"] == "lead" and c["is_archived"] is False
    assert c["research_json"] == research and c["website"] == "https://example.com"
    assert c["general_email"] == "sales@example.com" and c["created_by"]
    detail = admin.get(f"/api/companies/{c['id']}").json()
    assert detail["counts"] == {"open_tasks": 0, "conversations": 0, "deals": 0}
    assert detail["contacts"] == [] and detail["custom_values"] == {} and detail["tags"] == []
    rows = admin.get(f"/api/audit?entity_type=company&entity_id={c['id']}").json()["items"]
    assert [r["action"] for r in rows] == ["company.create"] and rows[0]["after_json"]["city"] == "الرياض"
    assert rows[0]["actor_name"] == "المشرف"


def test_company_update_audits_changed_fields_only(admin: TestClient) -> None:
    c = company(admin, city="جدة", fit_score=50)
    r = admin.patch(
        f"/api/companies/{c['id']}", json={"city": "الدمام", "fit_score": 50, "lifecycle_stage": "contacted"}
    )
    assert r.status_code == 200 and r.json()["city"] == "الدمام" and r.json()["updated_by"]
    rows = admin.get(f"/api/audit?entity_type=company&entity_id={c['id']}").json()["items"]
    update = next(r for r in rows if r["action"] == "company.update")
    assert update["before_json"] == {"city": "جدة", "lifecycle_stage": "lead"}
    assert update["after_json"] == {"city": "الدمام", "lifecycle_stage": "contacted"}


def test_company_validation(admin: TestClient) -> None:
    assert err(admin.post("/api/companies", json={"name": "   "})) == "validation"
    assert (
        err(admin.post("/api/companies", json={"name": "x", "website": "javascript:alert(1)"}))
        == "invalid_url"
    )
    assert err(admin.post("/api/companies", json={"name": "x", "general_email": "nope"})) == "invalid_email"
    assert err(admin.post("/api/companies", json={"name": "x", "audit_class": "Z"})) == "validation"
    assert admin.get("/api/companies/NOPE").status_code == 404


def test_company_filters_sort_and_pagination(admin: TestClient) -> None:
    a = company(admin, name="ألف", city="الرياض", audit_class="A1", fit_score=90)
    b = company(admin, name="باء", city="جدة", audit_class="B", fit_score=60, targeting_decision="استهداف")
    company(admin, name="جيم", city="الرياض", audit_class="C", fit_score=30)

    def ids(query: str) -> list[str]:
        r = admin.get(f"/api/companies?{query}")
        assert r.status_code == 200, r.text
        return [i["id"] for i in r.json()["items"]]

    assert set(ids("audit_class=A1&audit_class=B")) == {a["id"], b["id"]}
    assert set(ids("audit_class=A1,B")) == {a["id"], b["id"]}
    assert len(ids("city=الرياض")) == 2
    assert ids("min_score=80") == [a["id"]]
    assert ids("targeting_decision=استهداف") == [b["id"]]
    assert ids("sort=-fit_score")[0] == a["id"] and ids("sort=fit_score")[0] != a["id"]
    page = admin.get("/api/companies?page=2&page_size=2&sort=name").json()
    assert page["total"] == 3 and page["page"] == 2 and page["page_size"] == 2 and len(page["items"]) == 1
    r = admin.get("/api/companies?sort=password")
    assert r.status_code == 422 and err(r) == "invalid_sort"
    assert admin.get("/api/companies?page_size=500").status_code == 422


def test_archive_unarchive(admin: TestClient) -> None:
    c = company(admin)
    assert admin.post(f"/api/companies/{c['id']}/archive").json()["is_archived"] is True
    assert admin.get("/api/companies").json()["total"] == 0
    assert admin.get("/api/companies?is_archived=true").json()["total"] == 1
    assert admin.post(f"/api/companies/{c['id']}/unarchive").json()["is_archived"] is False
    assert admin.get("/api/companies").json()["total"] == 1


def test_company_delete_rules(admin: TestClient, operator: TestClient) -> None:
    c = company(admin)
    ct = contact(admin, company_id=c["id"], channels=[{"value_raw": "0550004040"}])
    assert operator.delete(f"/api/companies/{c['id']}").status_code == 403
    with write_session() as s:
        s.add(Deal(company_id=c["id"], title="صفقة"))
    r = admin.delete(f"/api/companies/{c['id']}")
    assert r.status_code == 409 and err(r) == "has_dependents" and r.json()["error"]["detail"]["deals"] == 1
    other = company(admin, name="شركة للحذف")
    contact(admin, company_id=other["id"], full_name="سالم", channels=[{"value_raw": "0500002391"}])
    assert admin.delete(f"/api/companies/{other['id']}").status_code == 204
    assert admin.get(f"/api/companies/{other['id']}").status_code == 404
    assert admin.get("/api/search?q=سالم").json()["contacts"] == []
    assert admin.get(f"/api/contacts/{ct['id']}").status_code == 200


def test_fts_arabic_variants(admin: TestClient) -> None:
    s = company(admin, name="شركة البستان", city="الرياض")
    i = company(admin, name="مؤسسة الإعمار", city="جدة", research_json={"المشروع": "أبراج الواجهة البحرية"})

    def found(q: str) -> list[str]:
        return [
            x["id"]
            for x in admin.get("/api/search", params={"q": q, "kinds": "companies"}).json()["companies"]
        ]

    assert s["id"] in found("بستان")
    assert s["id"] in found("البستان")
    assert s["id"] in found("رياض")
    assert i["id"] in found("الاعمار") and i["id"] in found("إعمار")
    assert i["id"] in found("ابراج البحرية")
    assert found("بستان") == [s["id"]]
    listed = admin.get("/api/companies", params={"q": "بستان"}).json()["items"]
    assert [x["id"] for x in listed] == [s["id"]]
    assert admin.get("/api/companies", params={"q": "شركة البس"}).json()["total"] == 1


def test_company_tags_filter_and_verified_mobile(admin: TestClient) -> None:
    a, b = company(admin, name="أ"), company(admin, name="ب")
    tag = admin.post("/api/tags", json={"name": "أولوية", "color": "#0a7"}).json()
    assert admin.post(
        "/api/tags/assign", json={"entity_type": "company", "entity_ids": [a["id"]], "tag_ids": [tag["id"]]}
    ).json() == {"count": 1}
    assert [x["id"] for x in admin.get("/api/companies?tag=أولوية").json()["items"]] == [a["id"]]
    assert admin.get(f"/api/companies/{a['id']}").json()["tags"][0]["name"] == "أولوية"
    ct = contact(admin, company_id=b["id"], channels=[{"value_raw": "0550004040"}])
    assert admin.get("/api/companies?has_verified_mobile=true").json()["total"] == 0
    with write_session() as s:
        from app.models import ContactChannel

        ch = s.query(ContactChannel).filter_by(contact_id=ct["id"]).one()
        ch.wa_exists = True
    assert [x["id"] for x in admin.get("/api/companies?has_verified_mobile=true").json()["items"]] == [
        b["id"]
    ]
    assert [x["id"] for x in admin.get("/api/companies?has_verified_mobile=false").json()["items"]] == [
        a["id"]
    ]


# ---- contacts and channels ---------------------------------------------------------------------------------
def test_contact_with_multi_phone_channels(admin: TestClient) -> None:
    c = company(admin)
    ct = contact(
        admin,
        company_id=c["id"],
        role="مدير المشاريع",
        is_decision_maker=True,
        channels=[
            {"value_raw": "0550004040 / 0500002391"},
            {"value_raw": "920000511"},
            {"value_raw": "+966556660755"},
            {"value_raw": "011 234 5678"},
            {"value_raw": "Info@Example.COM"},
        ],
    )
    chans = {ch["value_e164"] or ch["value_normalized"]: ch for ch in ct["channels"]}
    assert chans["+966550004040"]["kind"] == "mobile" and chans["+966500002391"]["kind"] == "mobile"
    assert chans["+966920000511"]["kind"] == "unified920"
    assert chans["+966556660755"]["kind"] == "mobile"
    assert chans["+966112345678"]["kind"] == "landline"
    assert chans["info@example.com"]["kind"] == "email"
    assert sum(ch["is_primary"] for ch in ct["channels"]) == 1
    assert ct["company_name"] == "شركة اختبار"
    detail = admin.get(f"/api/companies/{c['id']}").json()
    assert detail["contacts"][0]["id"] == ct["id"] and len(detail["contacts"][0]["channels"]) == 6


def test_add_channel_endpoint_and_kind_override(admin: TestClient) -> None:
    ct = contact(admin)
    r = admin.post(f"/api/contacts/{ct['id']}/channels", json={"value_raw": "920000511", "kind": "mobile"})
    assert r.status_code == 201
    ch = r.json()["channels"][0]
    assert ch["kind"] == "unified920" and ch["value_e164"] == "+966920000511" and ch["is_primary"] is True
    r = admin.post(f"/api/contacts/{ct['id']}/channels", json={"value_raw": "٠٥٥٠٠٠٤٠٤٠", "is_primary": True})
    primary = [c for c in r.json()["channels"] if c["is_primary"]]
    assert len(primary) == 1 and primary[0]["value_e164"] == "+966550004040"
    assert (
        err(admin.post(f"/api/contacts/{ct['id']}/channels", json={"value_raw": "12345"})) == "invalid_phone"
    )
    assert (
        err(admin.post(f"/api/contacts/{ct['id']}/channels", json={"value_raw": "x@y", "kind": "email"}))
        == "invalid_email"
    )


def test_duplicate_channel_conflict_names_owner(admin: TestClient) -> None:
    first = contact(admin, channels=[{"value_raw": "0550004040"}])
    second = contact(admin, full_name="خالد")
    r = admin.post(f"/api/contacts/{second['id']}/channels", json={"value_raw": "+966 55 000 4040"})
    assert r.status_code == 409 and err(r) == "duplicate_channel"
    assert r.json()["error"]["detail"]["contact_id"] == first["id"]
    r = admin.post("/api/contacts", json={"full_name": "ثالث", "channels": [{"value_raw": "966550004040"}]})
    assert r.status_code == 409
    assert admin.get("/api/contacts", params={"q": "ثالث"}).json()["total"] == 0


def test_update_and_delete_channel(admin: TestClient) -> None:
    ct = contact(admin, channels=[{"value_raw": "0550004040"}, {"value_raw": "0500002391"}])
    ch = next(c for c in ct["channels"] if c["value_e164"] == "+966500002391")
    r = admin.patch(f"/api/contacts/{ct['id']}/channels/{ch['id']}", json={"value_raw": "0503334444"})
    assert r.status_code == 200 and r.json()["value_e164"] == "+966503334444"
    first = next(c for c in ct["channels"] if c["value_e164"] == "+966550004040")
    r = admin.patch(f"/api/contacts/{ct['id']}/channels/{ch['id']}", json={"value_raw": "0550004040"})
    assert r.status_code == 409 and r.json()["error"]["detail"]["channel_id"] == first["id"]
    assert admin.delete(f"/api/contacts/{ct['id']}/channels/{first['id']}").status_code == 204
    left = admin.get(f"/api/contacts/{ct['id']}").json()["channels"]
    assert len(left) == 1 and left[0]["is_primary"] is True


def test_contact_search_by_phone_and_name(admin: TestClient) -> None:
    ct = contact(
        admin, full_name="عبدالله الشهري", role="مدير التسويق", channels=[{"value_raw": "0550004040"}]
    )
    for q in ("0550004040", "+966550004040", "055 000", "الشهري", "شهري", "التسويق"):
        res = admin.get("/api/search", params={"q": q, "kinds": "contacts"}).json()["contacts"]
        assert [x["id"] for x in res] == [ct["id"]], q
    assert admin.get("/api/contacts", params={"q": "0550004040"}).json()["total"] == 1


def test_contact_filters(admin: TestClient) -> None:
    c = company(admin)
    dm = contact(admin, company_id=c["id"], is_decision_maker=True)
    contact(admin, full_name="آخر", consent_status="implied_b2b")
    assert [x["id"] for x in admin.get(f"/api/contacts?company_id={c['id']}").json()["items"]] == [dm["id"]]
    assert admin.get("/api/contacts?is_decision_maker=true").json()["total"] == 1
    assert admin.get("/api/contacts?consent_status=implied_b2b").json()["total"] == 1
    assert admin.get("/api/contacts?has_whatsapp=true").json()["total"] == 0
    assert (
        err(admin.post("/api/contacts", json={"full_name": "x", "company_id": "NOPE"})) == "invalid_company"
    )


def test_opt_out_blocklists_phone_channels(admin: TestClient) -> None:
    ct = contact(admin, channels=[{"value_raw": "0550004040 / 920000511"}, {"value_raw": "a@b.example"}])
    with write_session() as s:
        s.add(Conversation(contact_id=ct["id"], wa_jid="966550004040@s.whatsapp.net"))
    r = admin.post(f"/api/contacts/{ct['id']}/opt-out", json={"reason": "طلب عدم التواصل"})
    assert r.status_code == 200
    body = r.json()
    assert body["consent_status"] == "opted_out" and body["opted_out_at"]
    with write_session() as s:
        blocked = {b.value_e164 for b in s.query(Blocklist).all()}
        assert blocked == {"+966550004040", "+966920000511"}
        assert s.query(Conversation).one().state == "opted_out"
    admin.post(f"/api/contacts/{ct['id']}/channels", json={"value_raw": "0500002391"})
    with write_session() as s:
        assert s.query(Blocklist).count() == 3
    assert admin.post(f"/api/contacts/{ct['id']}/opt-out", json={}).status_code == 200
    with write_session() as s:
        assert s.query(Blocklist).count() == 3


def test_contact_update_and_delete_rules(admin: TestClient) -> None:
    ct = contact(admin, channels=[{"value_raw": "0550004040"}])
    r = admin.patch(f"/api/contacts/{ct['id']}", json={"full_name": "محمد الأحمد", "role": "مدير"})
    assert r.status_code == 200 and r.json()["full_name"] == "محمد الأحمد"
    assert admin.get("/api/search?q=الاحمد&kinds=contacts").json()["contacts"][0]["id"] == ct["id"]
    with write_session() as s:
        s.add(Conversation(contact_id=ct["id"], wa_jid="x@s.whatsapp.net"))
    r = admin.delete(f"/api/contacts/{ct['id']}")
    assert r.status_code == 409 and err(r) == "has_conversations"
    other = contact(admin, full_name="للحذف", channels=[{"value_raw": "0500002391"}])
    assert admin.delete(f"/api/contacts/{other['id']}").status_code == 204
    assert admin.get(f"/api/contacts/{other['id']}").status_code == 404
    ok = admin.post("/api/contacts", json={"full_name": "جديد", "channels": [{"value_raw": "0500002391"}]})
    assert ok.status_code == 201
