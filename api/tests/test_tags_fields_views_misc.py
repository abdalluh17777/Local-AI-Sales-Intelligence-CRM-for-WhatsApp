"""Tags, custom fields, saved views, notifications, global search over messages, audit, CLI."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi.testclient import TestClient

from app.core.config import Settings, set_settings
from app.db import fts
from app.db.session import write_session
from app.models import Conversation, Message
from app.services.notifications import notify
from tests.conftest import err


def _company(client: TestClient, name: str = "شركة") -> str:
    return client.post("/api/companies", json={"name": name}).json()["id"]


# ---- tags --------------------------------------------------------------------------------------------------
def test_tags_crud_assign_unassign(admin: TestClient) -> None:
    a, b = _company(admin, "أ"), _company(admin, "ب")
    t1 = admin.post("/api/tags", json={"name": "مهم"}).json()
    t2 = admin.post("/api/tags", json={"name": "الرياض", "color": "#123456"}).json()
    assert err(admin.post("/api/tags", json={"name": " مهم "})) == "duplicate_tag"
    r = admin.post(
        "/api/tags/assign",
        json={"entity_type": "company", "entity_ids": [a, b], "tag_ids": [t1["id"], t2["id"]]},
    )
    assert r.json() == {"count": 4}
    assert admin.post(
        "/api/tags/assign", json={"entity_type": "company", "entity_ids": [a], "tag_ids": [t1["id"]]}
    ).json() == {"count": 0}
    usage = {t["name"]: t["usage_count"] for t in admin.get("/api/tags").json()["items"]}
    assert usage == {"مهم": 2, "الرياض": 2}
    r = admin.post(
        "/api/tags/unassign", json={"entity_type": "company", "entity_ids": [a], "tag_ids": [t1["id"]]}
    )
    assert r.json() == {"count": 1}
    assert [t["name"] for t in admin.get(f"/api/companies/{a}").json()["tags"]] == ["الرياض"]
    assert admin.patch(f"/api/tags/{t1['id']}", json={"name": "عاجل"}).json()["name"] == "عاجل"
    assert admin.delete(f"/api/tags/{t2['id']}").status_code == 204
    assert admin.get(f"/api/companies/{b}").json()["tags"] == [
        {"id": t1["id"], "name": "عاجل", "color": None}
    ]
    r = admin.post(
        "/api/tags/assign", json={"entity_type": "company", "entity_ids": ["NOPE"], "tag_ids": [t1["id"]]}
    )
    assert r.status_code == 404


# ---- custom fields -----------------------------------------------------------------------------------------
def test_custom_fields_definitions_and_typed_values(admin: TestClient, operator: TestClient) -> None:
    cid = _company(admin)
    defs = [
        {"entity_type": "company", "key": "units", "label_ar": "عدد الوحدات", "type": "number"},
        {
            "entity_type": "company",
            "key": "segment",
            "label_ar": "الشريحة",
            "type": "select",
            "options": ["سكني", "تجاري"],
        },
        {
            "entity_type": "company",
            "key": "channels",
            "label_ar": "القنوات",
            "type": "multiselect",
            "options": ["واتساب", "بريد"],
        },
        {"entity_type": "company", "key": "visit_on", "label_ar": "تاريخ الزيارة", "type": "date"},
        {
            "entity_type": "company",
            "key": "has_app",
            "label_ar": "لديه تطبيق",
            "type": "bool",
            "is_required": True,
        },
        {"entity_type": "company", "key": "portal", "label_ar": "البوابة", "type": "url"},
    ]
    for d in defs:
        assert admin.post("/api/custom-fields", json=d).status_code == 201
    assert operator.post("/api/custom-fields", json={**defs[0], "key": "other"}).status_code == 403
    assert err(admin.post("/api/custom-fields", json=defs[0])) == "duplicate_field"
    assert (
        err(admin.post("/api/custom-fields", json={**defs[1], "key": "seg2", "options": []}))
        == "options_required"
    )
    assert admin.post("/api/custom-fields", json={**defs[0], "key": "Bad Key"}).status_code == 422
    good = {
        "units": "120",
        "segment": "سكني",
        "channels": ["واتساب"],
        "visit_on": "2026-10-05",
        "has_app": True,
        "portal": "portal.example.com",
    }
    r = operator.put(f"/api/companies/{cid}/custom-values", json=good)
    assert r.status_code == 200, r.text
    assert r.json() == {**good, "units": 120, "portal": "https://portal.example.com"}
    assert admin.get(f"/api/companies/{cid}").json()["custom_values"]["segment"] == "سكني"
    for bad in (
        {"units": "many"},
        {"segment": "صناعي"},
        {"channels": ["فاكس"]},
        {"visit_on": "05/10/2026"},
        {"has_app": "yes"},
        {"portal": "javascript:x"},
    ):
        r = admin.put(f"/api/companies/{cid}/custom-values", json=bad)
        assert r.status_code == 422 and err(r) == "validation", bad
    assert err(admin.put(f"/api/companies/{cid}/custom-values", json={"nope": 1})) == "unknown_field"
    assert err(admin.put(f"/api/companies/{cid}/custom-values", json={"has_app": None})) == "validation"
    assert admin.put(f"/api/companies/{cid}/custom-values", json={"units": None}).json().get("units") is None
    assert admin.put("/api/companies/NOPE/custom-values", json={}).status_code == 404
    page = admin.get("/api/custom-fields?entity_type=company").json()
    fields = page["items"]
    assert len(fields) == 6 and page["total"] == 6
    field = next(f for f in fields if f["key"] == "segment")
    assert (
        admin.patch(f"/api/custom-fields/{field['id']}", json={"label_ar": "القطاع"}).json()["label_ar"]
        == "القطاع"
    )
    assert admin.delete(f"/api/custom-fields/{field['id']}").status_code == 204
    assert "segment" not in admin.get(f"/api/companies/{cid}/custom-values").json()


# ---- saved views -------------------------------------------------------------------------------------------
def test_saved_views_sharing(admin: TestClient, operator: TestClient) -> None:
    private = admin.post(
        "/api/views", json={"entity_type": "company", "name": "خاص", "filters_json": {"audit_class": ["A1"]}}
    ).json()
    shared = admin.post(
        "/api/views",
        json={
            "entity_type": "company",
            "name": "مشترك",
            "is_shared": True,
            "columns_json": ["name", "city"],
            "sort_json": ["-fit_score"],
        },
    ).json()
    assert private["is_owner"] is True and shared["columns_json"] == ["name", "city"]
    seen = {v["id"] for v in operator.get("/api/views?entity_type=company").json()["items"]}
    assert seen == {shared["id"]}
    assert operator.get(f"/api/views/{private['id']}").status_code == 404
    assert operator.get(f"/api/views/{shared['id']}").json()["is_owner"] is False
    assert operator.patch(f"/api/views/{shared['id']}", json={"name": "x"}).status_code == 403
    assert operator.delete(f"/api/views/{shared['id']}").status_code == 403
    mine = operator.post("/api/views", json={"entity_type": "contact", "name": "لي"}).json()
    assert operator.patch(f"/api/views/{mine['id']}", json={"is_shared": True}).json()["is_shared"] is True
    assert admin.patch(f"/api/views/{private['id']}", json={"name": "خاص 2"}).json()["name"] == "خاص 2"
    assert admin.delete(f"/api/views/{private['id']}").status_code == 204


# ---- notifications -----------------------------------------------------------------------------------------
def test_notifications_read_flow(admin: TestClient, operator: TestClient) -> None:
    me = admin.get("/api/auth/me").json()["user"]
    with write_session() as s:
        notify(s, None, "campaign.paused", "الحملة متوقفة", "انقطع الاتصال", "/campaigns/1")
        notify(s, me["id"], "reply", "رد جديد")
    page = admin.get("/api/notifications?unread=1").json()
    assert page["total"] == 2 and page["unread_count"] == 2 and page["items"][0]["title"] == "رد جديد"
    assert operator.get("/api/notifications").json()["total"] == 1
    first = page["items"][0]["id"]
    assert admin.post(f"/api/notifications/{first}/read").json()["read_at"]
    assert operator.post(f"/api/notifications/{first}/read").status_code == 404
    assert admin.get("/api/notifications?unread=1").json()["unread_count"] == 1
    assert admin.post("/api/notifications/read-all").json() == {"count": 1}
    assert admin.get("/api/notifications?unread=1").json()["total"] == 0
    assert admin.get("/api/notifications").json()["total"] == 2


# ---- search over messages ----------------------------------------------------------------------------------
def test_global_search_groups_and_message_snippets(admin: TestClient) -> None:
    cid = _company(admin, "شركة الأفق")
    with write_session() as s:
        conv = Conversation(company_id=cid, wa_jid="966550004040@s.whatsapp.net")
        s.add(conv)
        s.flush()
        msg = Message(
            conversation_id=conv.id,
            direction="inbound",
            body="نرغب في عرض سعر لمشروع الأفق السكني",
            occurred_at=datetime(2026, 10, 3, 9, tzinfo=UTC),
        )
        s.add(msg)
        s.flush()
        fts.index_message(s, msg)
        conv_id, msg_id = conv.id, msg.id
    body = admin.get("/api/search", params={"q": "الافق"}).json()
    assert set(body) == {"companies", "contacts", "messages"}
    assert [c["id"] for c in body["companies"]] == [cid]
    assert body["messages"][0]["id"] == msg_id and body["messages"][0]["conversation_id"] == conv_id
    assert "<mark>" in body["messages"][0]["snippet"]
    only = admin.get("/api/search", params={"q": "عرض سعر", "kinds": "messages"}).json()
    assert only["companies"] == [] and len(only["messages"]) == 1
    assert admin.get("/api/search", params={"q": ""}).json() == {
        "companies": [],
        "contacts": [],
        "messages": [],
    }
    r = admin.delete(f"/api/companies/{cid}")
    assert r.status_code == 409 and r.json()["error"]["detail"]["messages"] == 1


# ---- audit and CLI -----------------------------------------------------------------------------------------
def test_audit_admin_only_and_login_events(admin: TestClient, operator: TestClient) -> None:
    assert operator.get("/api/audit").status_code == 403
    items = admin.get("/api/audit?limit=200").json()["items"]
    actions = {i["action"] for i in items}
    assert {"user.create", "auth.login"} <= actions
    assert all(
        set(i)
        >= {"actor_user_id", "action", "entity_type", "entity_id", "before_json", "after_json", "at", "ip"}
        for i in items
    )


def test_cli_create_admin_and_migrate(settings: Settings, capsys) -> None:
    from app.cli import main as cli_main

    set_settings(settings)
    try:
        assert cli_main(["migrate"]) == 0
        assert (
            cli_main(
                [
                    "create-admin",
                    "--name",
                    "مشرف",
                    "--email",
                    "boss@salesai.local",
                    "--password",
                    "Very-Secret-2026",
                ]
            )
            == 0
        )
        assert (
            cli_main(
                [
                    "create-admin",
                    "--name",
                    "x",
                    "--email",
                    "boss@salesai.local",
                    "--password",
                    "Very-Secret-2026",
                ]
            )
            == 1
        )
        assert cli_main(["create-admin", "--name", "x", "--email", "x@y.example", "--password", "short"]) == 2
        assert cli_main(["reindex"]) == 0
        out = capsys.readouterr().out
        assert "admin created: boss@salesai.local" in out and "reindexed" in out
    finally:
        from app.db import session as db_session

        db_session.dispose()
        set_settings(Settings())


def test_cli_export_openapi(settings: Settings, tmp_path) -> None:
    from app.cli import main as cli_main

    set_settings(settings)
    target = tmp_path / "openapi-out.json"
    try:
        assert cli_main(["export-openapi", str(target)]) == 0
        assert target.exists() and "/api/search" in target.read_text(encoding="utf-8")
    finally:
        from app.db import session as db_session

        db_session.dispose()
        set_settings(Settings())


def test_small_lists_use_the_page_envelope(admin: TestClient) -> None:
    for name in ("ج", "ب", "أ"):
        admin.post("/api/tags", json={"name": name})
    page = admin.get("/api/tags?page_size=2&sort=-name").json()
    assert page["total"] == 3 and page["page_size"] == 2 and [t["name"] for t in page["items"]] == ["ج", "ب"]
    assert [t["name"] for t in admin.get("/api/tags?page=2&page_size=2").json()["items"]] == ["ج"]
    assert err(admin.get("/api/views?sort=nope")) == "invalid_sort"
    assert admin.get("/api/custom-fields").json() == {"items": [], "total": 0, "page": 1, "page_size": 50}
