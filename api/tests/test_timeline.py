"""activities (manual logging, follow-ups), notes, attachments."""

from __future__ import annotations

from pathlib import Path
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.services import attachments as attachments_service
from tests.conftest import err
from tests.helpers import company, contact, deal


# ---- activities -------------------------------------------------------------------------------------------
def test_log_call_with_followup_creates_task_and_marks_contacted(admin: TestClient) -> None:
    c = company(admin, name="شركة الأفق")
    person = contact(admin, company_id=c["id"])
    body = {
        "kind": "call",
        "contact_id": person["id"],
        "summary": "اتصال تعريفي، طلب عرضاً",
        "payload_json": {
            "outcome": "مهتم",
            "duration_min": 7,
            "direction": "outbound",
            "next_action": "إرسال العرض",
            "next_followup_at": "2026-10-10T07:00:00Z",
        },
        "occurred_at": "2026-10-03T09:00:00Z",
    }
    r = admin.post("/api/activities", json=body)
    assert r.status_code == 201, r.text
    out = r.json()
    act = out["activity"]
    assert (
        act["company_id"] == c["id"] and act["contact_name"] == "محمد أحمد" and act["actor_name"] == "المشرف"
    )
    assert act["payload_json"]["outcome"] == "مهتم" and act["payload_json"]["duration_min"] == 7
    task = admin.get(f"/api/tasks/{out['followup_task_id']}").json()
    assert task["kind"] == "followup" and task["title"] == "إرسال العرض" and task["company_id"] == c["id"]
    assert task["due_at"].startswith("2026-10-10T07:00") and task["assignee_name"] == "المشرف"
    detail = admin.get(f"/api/companies/{c['id']}").json()
    assert detail["lifecycle_stage"] == "contacted"
    #: operational state under «_» keys, exposed as CompanyOut.last_contact_at
    assert detail["research_json"]["_last_contact_at"].startswith("2026-10-03T09:00")
    assert detail["research_json"]["_last_contact_kind"] == "call"
    assert "last_contact_at" not in detail["research_json"]
    assert detail["last_contact_at"].startswith("2026-10-03T09:00") and detail["last_contact_kind"] == "call"


def test_activity_list_newest_first_and_filters(admin: TestClient) -> None:
    c = company(admin)
    for i, (kind, at) in enumerate(
        [
            ("note", "2026-09-01T10:00:00Z"),
            ("email", "2026-09-03T10:00:00Z"),
            ("meeting", "2026-09-02T10:00:00Z"),
        ]
    ):
        r = admin.post(
            "/api/activities",
            json={"kind": kind, "company_id": c["id"], "summary": f"نشاط {i}", "occurred_at": at},
        )
        assert r.status_code == 201
    items = admin.get(f"/api/activities?company_id={c['id']}&kind=note,email,meeting").json()["items"]
    assert [a["kind"] for a in items] == ["email", "meeting", "note"]
    page = admin.get(f"/api/activities?company_id={c['id']}&kind=email&page_size=1").json()
    assert page["total"] == 1 and page["items"][0]["summary"] == "نشاط 1"
    # a note does not change the lifecycle; the e-mail did
    assert admin.get(f"/api/companies/{c['id']}").json()["lifecycle_stage"] == "contacted"


def test_activity_validation(admin: TestClient) -> None:
    assert err(admin.post("/api/activities", json={"kind": "call", "summary": "x"})) == "missing_entity"
    assert err(
        admin.post("/api/activities", json={"kind": "call", "summary": "x", "company_id": "nope"})
    ) == ("invalid_company")
    c = company(admin)
    assert err(
        admin.post("/api/activities", json={"kind": "wa_message", "summary": "x", "company_id": c["id"]})
    ) == ("validation")
    assert err(
        admin.post("/api/activities", json={"kind": "call", "summary": "  ", "company_id": c["id"]})
    ) == ("validation")


# ---- notes ------------------------------------------------------------------------------------------------
def test_notes_crud_pinned_first(admin: TestClient, operator: TestClient) -> None:
    c = company(admin)
    first = admin.post(
        "/api/notes", json={"entity_type": "company", "entity_id": c["id"], "body_md": "أولى"}
    ).json()
    pinned = operator.post(
        "/api/notes",
        json={"entity_type": "company", "entity_id": c["id"], "body_md": "**مهم**", "is_pinned": True},
    ).json()
    last = admin.post(
        "/api/notes", json={"entity_type": "company", "entity_id": c["id"], "body_md": "أخيرة"}
    ).json()
    items = admin.get(f"/api/notes?entity_type=company&entity_id={c['id']}").json()["items"]
    assert [n["id"] for n in items] == [pinned["id"], last["id"], first["id"]]
    assert items[0]["author_name"] == "مشغل أول"
    r = admin.patch(f"/api/notes/{first['id']}", json={"is_pinned": True, "body_md": "أولى معدلة"})
    assert r.json()["is_pinned"] and r.json()["body_md"] == "أولى معدلة"
    assert admin.get(f"/api/notes?entity_id={c['id']}&pinned=true").json()["total"] == 2
    assert admin.delete(f"/api/notes/{last['id']}").status_code == 204
    assert admin.get(f"/api/notes/{last['id']}").status_code == 404
    assert err(
        admin.post("/api/notes", json={"entity_type": "company", "entity_id": "nope", "body_md": "x"})
    ) == ("invalid_entity")
    assert err(
        admin.post("/api/notes", json={"entity_type": "task", "entity_id": c["id"], "body_md": "x"})
    ) == ("validation")


# ---- attachments ------------------------------------------------------------------------------------------
def _upload(
    client: TestClient,
    entity_type: str,
    entity_id: str,
    name: str,
    data: bytes,
    mime: str = "application/pdf",
):
    return client.post(
        "/api/attachments",
        data={"entity_type": entity_type, "entity_id": entity_id},
        files={"file": (name, data, mime)},
    )


def test_attachment_upload_download_and_delete(admin: TestClient, settings: Settings) -> None:
    c = company(admin)
    payload = b"%PDF-1.4 test file"
    r = _upload(admin, "company", c["id"], "../عرض سعر نهائي.PDF", payload)
    assert r.status_code == 201, r.text
    att = r.json()
    assert (
        att["file_name"] == "عرض_سعر_نهائي.pdf"
        and att["size"] == len(payload)
        and att["mime"] == "application/pdf"
    )
    assert len(att["sha256"]) == 64 and att["stored_path"].startswith("company/")
    stored = Path(settings.attachments_dir) / att["stored_path"]
    assert stored.read_bytes() == payload and stored.name.endswith("_عرض_سعر_نهائي.pdf")
    dl = admin.get(att["download_url"])
    assert dl.status_code == 200 and dl.content == payload
    disposition = dl.headers["content-disposition"]
    assert "filename*=UTF-8''" + quote("عرض_سعر_نهائي.pdf", safe="") in disposition
    assert 'filename="' in disposition and disposition.isascii()
    acts = admin.get(f"/api/activities?company_id={c['id']}&kind=attachment_added").json()["items"]
    assert acts[0]["payload_json"]["attachment_id"] == att["id"]
    listed = admin.get(f"/api/attachments?entity_type=company&entity_id={c['id']}").json()
    assert [a["id"] for a in listed] == [att["id"]]
    assert admin.delete(f"/api/attachments/{att['id']}").status_code == 204
    assert not stored.exists() and admin.get(f"/api/attachments/{att['id']}").status_code == 404


def test_attachment_validation(admin: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    c = company(admin)
    d = deal(admin, c["id"])
    assert err(_upload(admin, "company", c["id"], "virus.exe", b"MZ", "application/octet-stream")) == (
        "file_type_not_allowed"
    )
    assert err(_upload(admin, "company", "nope", "a.pdf", b"x")) == "invalid_entity"
    assert err(_upload(admin, "company", c["id"], "empty.txt", b"", "text/plain")) == "empty_file"
    monkeypatch.setattr(attachments_service, "MAX_BYTES", 10)
    r = _upload(admin, "deal", d["id"], "big.csv", b"x" * 11, "text/csv")
    assert r.status_code == 413 and err(r) == "too_large"
    ok = _upload(admin, "deal", d["id"], "small.csv", b"a,b\n", "text/csv")
    assert ok.status_code == 201 and ok.json()["entity_type"] == "deal"


def test_safe_name_and_content_disposition() -> None:
    assert attachments_service.safe_name('..\\..\\evil<>:"|?*.TXT') == "evil.txt"
    assert attachments_service.safe_name("CON.pdf") == "_CON.pdf"
    assert attachments_service.safe_name("") == "file"
    long_name = "ا" * 300 + ".xlsx"
    assert len(attachments_service.safe_name(long_name)) <= 120 and attachments_service.safe_name(
        long_name
    ).endswith(".xlsx")
    header = attachments_service.content_disposition("تقرير.pdf")
    assert header.startswith("attachment; filename=\"file.pdf\"; filename*=UTF-8''")
