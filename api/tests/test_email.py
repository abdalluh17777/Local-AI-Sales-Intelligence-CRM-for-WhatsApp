"""E-mail: SMTP settings in secrets.json, test, AI draft (``email_draft``), send (fake SMTP),
mailto."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

import json
from email.message import EmailMessage
from typing import Any

import aiosmtplib
import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.db.session import SessionLocal
from app.email import service as email_service
from app.models import Activity, AiSuggestion, Company
from tests.conftest import err
from tests.fixtures.fake_ollama import (  # noqa: F401
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_operator,
    ai_settings,
    create_company,
    create_contact,
    fake,
    fake_ollama_server,
)

SMTP = {
    "host": "smtp.example.com",
    "port": 587,
    "username": "sales@memar.example",
    "password": "S3cret!pass",
    "from_name": "فريق معمار",
    "from_email": "sales@memar.example",
    "use_tls": True,
}


class FakeSMTP:
    def __init__(self) -> None:
        self.sent: list[tuple[EmailMessage, dict[str, Any]]] = []
        self.fail: Exception | None = None

    async def send(self, message: EmailMessage, **kwargs: Any) -> tuple[dict, str]:
        if self.fail is not None:
            raise self.fail
        self.sent.append((message, kwargs))
        return {}, "250 OK"


@pytest.fixture
def smtp(monkeypatch: pytest.MonkeyPatch) -> FakeSMTP:
    fake_smtp = FakeSMTP()
    monkeypatch.setattr(aiosmtplib, "send", fake_smtp.send)
    return fake_smtp


def configure(client: Any, **extra: Any) -> dict[str, Any]:
    r = client.put("/api/email/settings", json={**SMTP, **extra})
    assert r.status_code == 200, r.text
    return r.json()


def test_settings_live_in_secrets_json_and_the_password_is_masked(ai_admin, ai_operator) -> None:  # noqa: ANN001
    assert ai_admin.get("/api/email/settings").json()["configured"] is False
    out = configure(ai_admin)
    assert out["configured"] and out["password"] == "********" and out["has_password"]
    secrets = json.loads(get_settings().secrets_path.read_text(encoding="utf-8"))
    assert secrets["smtp"]["password"] == "S3cret!pass" and secrets["gateway_token"]  # other secrets kept
    kept = ai_admin.put("/api/email/settings", json={**SMTP, "password": "********", "port": 465}).json()
    assert kept["port"] == 465 and kept["has_password"]
    assert (
        json.loads(get_settings().secrets_path.read_text(encoding="utf-8"))["smtp"]["password"]
        == "S3cret!pass"
    )
    bad = ai_admin.put("/api/email/settings", json={**SMTP, "from_email": "nope"})
    assert bad.status_code == 422 and err(bad) == "invalid_email"
    assert ai_operator.get("/api/email/settings").status_code == 403
    assert ai_operator.put("/api/email/settings", json=SMTP).status_code == 403
    assert ai_admin.delete("/api/email/settings").status_code == 204
    assert ai_admin.get("/api/email/settings").json()["configured"] is False
    assert "smtp" not in json.loads(get_settings().secrets_path.read_text(encoding="utf-8"))


def test_send_without_settings_is_503(ai_admin, smtp: FakeSMTP) -> None:  # noqa: ANN001
    r = ai_admin.post("/api/email/send", json={"to_email": "a@b.example", "subject": "x", "body_text": "y"})
    assert r.status_code == 503 and err(r) == "email_not_configured"
    assert ai_admin.post("/api/email/test").status_code == 503
    assert smtp.sent == []


def test_test_email_goes_to_the_admin(ai_admin, smtp: FakeSMTP) -> None:  # noqa: ANN001
    configure(ai_admin)
    r = ai_admin.post("/api/email/test")
    assert r.status_code == 200 and r.json() == {"sent": True, "to": "admin@salesai.local"}
    message, kwargs = smtp.sent[0]
    assert message["To"] == "admin@salesai.local" and kwargs["start_tls"] is True and kwargs["port"] == 587
    assert kwargs["username"] == "sales@memar.example" and kwargs["hostname"] == "smtp.example.com"


def test_send_logs_an_activity_and_moves_the_lead(ai_admin, smtp: FakeSMTP) -> None:  # noqa: ANN001
    configure(ai_admin, port=465)
    company = create_company(ai_admin)
    contact = ai_admin.post(
        "/api/contacts",
        json={
            "company_id": company["id"],
            "full_name": "م. خالد",
            "channels": [{"value_raw": "Khaled@Baha.example"}, {"value_raw": "0551112233"}],
        },
    ).json()
    att = ai_admin.post(
        "/api/attachments",
        data={"entity_type": "company", "entity_id": company["id"]},
        files={"file": ("عرض.pdf", b"%PDF-1.4 test", "application/pdf")},
    ).json()
    r = ai_admin.post(
        "/api/email/send",
        json={
            "contact_id": contact["id"],
            "subject": "منصة معمار لمشاريع باحة",
            "body_text": "السلام عليكم م. خالد،\nنص الرسالة.",
            "attachment_ids": [att["id"]],
        },
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["sent"] and out["to"] == "khaled@baha.example" and out["message_id"]
    message, kwargs = smtp.sent[0]
    assert kwargs["use_tls"] is True and "start_tls" not in kwargs  # port 465: implicit TLS
    assert message["Subject"] == "منصة معمار لمشاريع باحة"
    parts = list(message.iter_attachments())
    assert [p.get_filename() for p in parts] == ["عرض.pdf"] and parts[0].get_content() == b"%PDF-1.4 test"
    with SessionLocal() as s:
        act = s.get(Activity, out["activity_id"])
        assert act.kind == "email" and act.payload_json["to"] == "khaled@baha.example"
        assert act.payload_json["attachments"][0]["id"] == att["id"] and act.contact_id == contact["id"]
        assert s.get(Company, company["id"]).lifecycle_stage == "contacted"


def test_send_errors(ai_admin, smtp: FakeSMTP) -> None:  # noqa: ANN001
    configure(ai_admin)
    company = create_company(ai_admin)
    no_mail = create_contact(ai_admin, company["id"])
    r = ai_admin.post("/api/email/send", json={"contact_id": no_mail["id"], "subject": "x", "body_text": "y"})
    assert r.status_code == 422 and err(r) == "no_email"
    assert ai_admin.post("/api/email/send", json={"subject": "x", "body_text": "y"}).status_code == 422
    smtp.fail = aiosmtplib.SMTPResponseException(550, "mailbox unavailable")
    r = ai_admin.post("/api/email/send", json={"to_email": "a@b.example", "subject": "x", "body_text": "y"})
    assert r.status_code == 502 and err(r) == "email_failed"
    with SessionLocal() as s:
        assert s.scalars(select(Activity).where(Activity.kind == "email")).all() == []


def test_draft_creates_an_email_suggestion_and_sending_decides_it(
    ai_admin,
    fake: FakeOllama,
    smtp: FakeSMTP,  # noqa: ANN001
) -> None:
    configure(ai_admin)
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    r = ai_admin.post(
        "/api/email/draft",
        json={"company_id": company["id"], "contact_id": contact["id"], "purpose": "opening"},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    out = body["output"]
    assert out["subject"] and "<script>" not in out["body_markdown"] and out["purpose"] == "opening"
    assert [s["kind"] for s in body["suggestions"]] == ["email"]
    sid = body["suggestions"][0]["id"]
    assert body["job"]["prompt_version"].startswith("email_draft@1/")
    r = ai_admin.post(
        "/api/email/send",
        json={
            "to_email": "khaled@baha.example",
            "company_id": company["id"],
            "subject": out["subject"],
            "body_text": out["body_text"] + "\nإضافة",
            "suggestion_id": sid,
        },
    )
    assert r.status_code == 200, r.text
    with SessionLocal() as s:
        sug = s.get(AiSuggestion, sid)
        assert sug.decision == "edited" and sug.final_text.endswith("إضافة")


def test_mailto_fallback(ai_admin) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    contact = ai_admin.post(
        "/api/contacts",
        json={"company_id": company["id"], "full_name": "سعد", "channels": [{"value_raw": "saad@x.example"}]},
    ).json()
    r = ai_admin.get(
        "/api/email/mailto", params={"contact_id": contact["id"], "subject": "عرض", "body": "سطر 1\nسطر 2"}
    )
    assert r.status_code == 200
    url = r.json()["url"]
    assert url.startswith("mailto:saad@x.example?subject=") and "%0D%0A" in url
    assert ai_admin.get("/api/email/mailto", params={"to": "bad"}).status_code == 422
    assert email_service.mailto("a@b.example", None, None) == "mailto:a@b.example"
