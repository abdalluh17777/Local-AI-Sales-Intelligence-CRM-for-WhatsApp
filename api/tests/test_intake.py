"""Website lead intake (``POST /api/intake/lead``)."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.time import ensure_utc, is_within_business_hours, now_utc
from app.db.session import SessionLocal
from app.integrations import intake, webhooks
from app.models import (
    Activity,
    Company,
    Contact,
    ContactChannel,
    EntityTag,
    Note,
    Notification,
    Tag,
    Task,
    User,
    WebhookDelivery,
)
from tests.conftest import OPERATOR, err
from tests.test_api_tokens import bearer, make_token

LEAD = {
    "company_name": "شركة الأفق العقارية",
    "contact_name": "م. سامي الحربي",
    "phone": "0551234000",
    "email": "Sami@Ofuq.example",
    "city": "جدة",
    "note": "نريد عرضًا على مشروع 120 وحدة",
}


@pytest.fixture
def site(admin: TestClient, app: Any, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(webhooks, "AUTO_DELIVER", False)
    intake.reset_rate_limits()
    admin.post("/api/webhooks", json={"url": "https://hooks.example.com/x", "events": ["contact.created"]})
    token = make_token(admin, name="نموذج الموقع", scopes=["intake"])
    assert token["scopes"] == ["intake"]
    return bearer(app, token["token"])


def test_new_lead_creates_company_contact_tag_task_note_notification_and_webhook(
    site: TestClient, admin: TestClient
) -> None:
    admin.post("/api/users", json=OPERATOR)  # an operator: no notification for them (admins only)
    r = site.post("/api/intake/lead", json=LEAD)
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["created_company"] and out["created_contact"] and out["matched_by"] is None
    assert out["pending_review"] is False and out["duplicate"] is False and out["added_channels"] == []
    with SessionLocal() as s:
        company = s.get(Company, out["company_id"])
        assert company.name == LEAD["company_name"] and company.city == "جدة" and company.source == "الموقع"
        assert company.lifecycle_stage == "lead"
        assert "_intake_pending" not in (company.research_json or {})
        contact = s.get(Contact, out["contact_id"])
        assert contact.full_name == "م. سامي الحربي" and contact.source == "website"
        values = sorted(ch.value_normalized for ch in contact.channels)
        assert values == ["+966551234000", "sami@ofuq.example"]
        tag = s.get(Tag, out["tag_id"])
        assert tag.name == "موقع"
        assert s.scalars(
            select(EntityTag).where(EntityTag.entity_id == company.id, EntityTag.tag_id == tag.id)
        ).one()
        task = s.get(Task, out["task_id"])
        assert (
            task.title == "متابعة طلب من الموقع" and task.company_id == company.id and task.status == "open"
        )
        assert "120 وحدة" in (task.description or "")
        # due at the next business hour (never «now»), reminder 15 minutes before
        due = ensure_utc(task.due_at)
        assert due >= now_utc() + timedelta(minutes=59) and is_within_business_hours(due)
        assert ensure_utc(task.reminder_at) == due - timedelta(minutes=15)
        act = s.get(Activity, out["activity_id"])
        assert act.kind == "lead_intake" and act.payload_json["phone"] == "+966551234000"
        note = s.scalars(select(Note).where(Note.entity_id == company.id)).one()
        assert "طلب من الموقع" in note.body_md
        notes = list(s.scalars(select(Notification).where(Notification.kind == "intake.lead")))
        admins = {u.id for u in s.scalars(select(User).where(User.role == "admin"))}
        assert len(notes) == 1 and {n.user_id for n in notes} == admins  # admins only, not every user
        assert notes[0].link == f"/companies/{company.id}"
        assert notes[0].body is not None and "⁦+966551234000⁩" in notes[0].body  # isolated phone
        delivery = s.scalars(select(WebhookDelivery)).one()
        assert delivery.event == "contact.created" and delivery.payload_json["data"]["source"] == "website"


def test_a_match_is_never_changed(site: TestClient) -> None:
    first = site.post("/api/intake/lead", json=LEAD).json()
    # (1) the known phone with an attacker e-mail: no channel joins the known contact
    r = site.post(
        "/api/intake/lead",
        json={
            "company_name": "شركة مزيفة تماما",
            "phone": "+966 55 123 4000",
            "email": "attacker@example.com",
        },
    )
    assert r.status_code == 201, r.text
    again = r.json()
    assert again["matched_by"] == "phone" and again["company_id"] == first["company_id"]
    assert again["pending_review"] is True and again["added_channels"] == []
    assert again["contact_id"] is None and not again["created_contact"] and not again["created_company"]
    assert again["tag_id"] is None
    # (2) the known e-mail with a new phone
    by_mail = site.post(
        "/api/intake/lead", json={"company_name": "x", "email": "sami@ofuq.example", "phone": "0559998877"}
    ).json()
    assert by_mail["matched_by"] == "email" and by_mail["added_channels"] == []
    # (3) the company name (spacing ignored): no contact with the attacker's phone inside the company
    by_name = site.post(
        "/api/intake/lead", json={"company_name": "شركة  الأفق العقارية", "phone": "0550000744"}
    ).json()
    assert by_name["matched_by"] == "name" and by_name["company_id"] == first["company_id"]
    assert by_name["contact_id"] is None and not by_name["created_contact"]
    with SessionLocal() as s:
        assert s.scalar(select(Company).where(Company.name == "شركة مزيفة تماما")) is None
        values = sorted(s.scalars(select(ContactChannel.value_normalized)))
        assert values == ["+966551234000", "sami@ofuq.example"]  # nothing was added anywhere
        assert len(s.scalars(select(Contact)).all()) == 1
        company = s.get(Company, first["company_id"])
        pending = company.research_json["_intake_pending"]
        assert [p["matched_by"] for p in pending] == ["phone", "email", "name"]
        assert pending[0]["email"] == "attacker@example.com" and pending[0]["matched_contact_id"]
        assert pending[2]["phone"] == "+966550000744" and pending[2]["matched_contact_id"] is None
        tasks = s.scalars(select(Task).where(Task.title == "طلب من الموقع")).all()
        assert len(tasks) == 3
        assert any("attacker@example.com" in (t.description or "") for t in tasks)
        notes = s.scalars(select(Note).where(Note.entity_id == company.id)).all()
        assert len(notes) == 4 and any("attacker@example.com" in n.body_md for n in notes)


def test_an_archived_company_is_not_unarchived(site: TestClient, admin: TestClient) -> None:
    company = admin.post("/api/companies", json={"name": "شركة مؤرشفة للاختبار"}).json()
    admin.post(f"/api/companies/{company['id']}/archive")
    out = site.post("/api/intake/lead", json={"company_name": "شركة مؤرشفة للاختبار"}).json()
    assert out["matched_by"] == "name" and out["company_id"] == company["id"]
    with SessionLocal() as s:
        assert s.get(Company, company["id"]).is_archived is True


def test_intake_validation_and_scopes(site: TestClient, admin: TestClient, app: Any) -> None:
    r = site.post("/api/intake/lead", json={"company_name": "شركة", "phone": "12"})
    assert r.status_code == 422 and err(r) == "invalid_phone"
    r = site.post("/api/intake/lead", json={"company_name": "شركة", "email": "no-at"})
    assert r.status_code == 422 and err(r) == "invalid_email"
    assert site.post("/api/intake/lead", json={"phone": "0551234000"}).status_code == 422
    reader = bearer(app, make_token(admin, name="قراءة", scopes=["read"])["token"])
    r = reader.post("/api/intake/lead", json=LEAD)
    assert r.status_code == 403 and err(r) == "token_read_only"
    assert TestClient(app).post("/api/intake/lead", json=LEAD).status_code == 401
    assert admin.post("/api/intake/lead", json={"company_name": "شركة من المشرف"}).status_code == 201
