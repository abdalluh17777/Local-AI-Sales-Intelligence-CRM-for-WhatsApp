"""Intake rate limit, 10-minute dedupe and the «طلب من الموقع» review (merge /
dismiss) of a request that matched an existing company."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.ratelimit import RateLimited, RateLimiter
from app.db.session import SessionLocal
from app.integrations import intake, webhooks
from app.models import Activity, Company, Contact, ContactChannel, EntityTag, Tag, Task
from tests.conftest import err
from tests.test_api_tokens import bearer, make_token
from tests.test_intake import LEAD


@pytest.fixture
def site(admin: TestClient, app: Any, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(webhooks, "AUTO_DELIVER", False)
    intake.reset_rate_limits()
    return bearer(app, make_token(admin, name="نموذج الموقع", scopes=["intake"])["token"])


def test_the_shared_rate_limiter() -> None:
    now = {"t": 1000.0}
    limiter = RateLimiter("test", [(2, 60), (3, 3600)], clock=lambda: now["t"])
    limiter.hit("a")
    limiter.hit("a")
    limiter.hit("b")  # keys are independent
    with pytest.raises(RateLimited) as exc:
        limiter.hit("a")
    assert exc.value.status == 429 and exc.value.window == "minute"
    assert exc.value.headers == {"Retry-After": "61"}
    now["t"] += 61
    limiter.hit("a")  # the refused call was not counted; the minute window moved on
    with pytest.raises(RateLimited) as exc:
        limiter.hit("a")
    assert exc.value.window == "hour" and 0 < exc.value.retry_after <= 3600
    limiter.reset()
    limiter.hit("a")


# Every column of the records a website request may match (companies/contacts/channels/tags): only
# research_json._intake_pending and the bookkeeping columns of the matched company may change.
def _snapshot() -> dict[str, Any]:
    with SessionLocal() as s:

        def rows(model: Any) -> dict[str, dict[str, Any]]:
            out = {}
            for r in s.scalars(select(model)):
                values = {c.name: getattr(r, c.name) for c in model.__table__.columns}
                out[str(values.get("id") or values)] = values
            return out

        return {
            "companies": rows(Company),
            "contacts": rows(Contact),
            "channels": rows(ContactChannel),
            "entity_tags": {f"{t.entity_id}:{t.tag_id}": 1 for t in s.scalars(select(EntityTag))},
        }


def test_a_matched_record_is_read_only_by_construction(site: TestClient, admin: TestClient) -> None:
    first = site.post("/api/intake/lead", json=LEAD).json()
    other = admin.post("/api/companies", json={"name": "شركة مؤرشفة", "city": "الدمام"}).json()
    admin.post(f"/api/companies/{other['id']}/archive")
    before = _snapshot()
    attacks = [
        {"company_name": "اسم مزيف", "phone": "0551234000", "email": "attacker@example.com", "city": "جدة"},
        {"company_name": "x", "email": "sami@ofuq.example", "phone": "0559998877", "contact_name": "دخيل"},
        {"company_name": "شركة  الأفق العقارية", "phone": "0550000744", "email": "x@example.com"},
        {"company_name": "شركة مؤرشفة", "phone": "0550000745", "city": "مكة", "source": "إعلان"},
    ]
    for body in attacks:
        r = site.post("/api/intake/lead", json=body)
        assert r.status_code == 201 and r.json()["pending_review"] is True, r.text
    after = _snapshot()
    assert after["contacts"] == before["contacts"]
    assert after["channels"] == before["channels"]
    assert after["entity_tags"] == before["entity_tags"]
    assert set(after["companies"]) == set(before["companies"])  # no company created either
    for cid, row in before["companies"].items():
        changed = {k for k in row if row[k] != after["companies"][cid][k]}
        assert changed <= {"research_json", "updated_at", "updated_by"}, (cid, changed)
        if "research_json" in changed:
            old, new = dict(row["research_json"] or {}), dict(after["companies"][cid]["research_json"] or {})
            new.pop("_intake_pending")
            old.pop("_intake_pending", None)
            assert new == old
    assert after["companies"][other["id"]]["is_archived"] is True
    assert first["company_id"] in after["companies"]


def test_rate_limit_per_token_20_a_minute_and_200_a_day(
    site: TestClient, admin: TestClient, app: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = {"t": 1_000_000.0}
    monkeypatch.setattr(intake.LIMITER, "clock", lambda: clock["t"])
    for i in range(20):
        r = site.post("/api/intake/lead", json={"company_name": f"شركة فيض {i}"})
        assert r.status_code == 201, (i, r.text)
    r = site.post("/api/intake/lead", json={"company_name": "شركة فيض 20"})
    assert r.status_code == 429 and err(r) == "rate_limited"
    assert int(r.headers["Retry-After"]) == 61 and r.json()["error"]["detail"]["limit"] == "minute"
    # another token has its own budget
    other = bearer(app, make_token(admin, name="موقع آخر", scopes=["intake"])["token"])
    assert other.post("/api/intake/lead", json={"company_name": "شركة من موقع آخر"}).status_code == 201
    # a minute later the first token may send again; the day budget is 200
    for i in range(9):
        clock["t"] += 61
        for j in range(20):
            r = site.post("/api/intake/lead", json={"company_name": "x", "phone": "12"})  # 422s count too
            assert r.status_code == 422, (i, j, r.text)
    clock["t"] += 61
    r = site.post("/api/intake/lead", json={"company_name": "شركة اليوم"})
    assert r.status_code == 429 and r.json()["error"]["detail"]["limit"] == "day"
    assert 0 < int(r.headers["Retry-After"]) <= 86400
    with SessionLocal() as s:
        assert s.scalar(select(Company).where(Company.name == "شركة فيض 20")) is None


def test_identical_submissions_within_ten_minutes_are_deduped(site: TestClient) -> None:
    first = site.post("/api/intake/lead", json=LEAD)
    assert first.status_code == 201
    same = {**LEAD, "company_name": "  شركة الأفق  العقارية ", "email": "SAMI@ofuq.example"}
    again = site.post("/api/intake/lead", json=same)
    assert again.status_code == 200, again.text
    body = again.json()
    assert body["duplicate"] is True and body["company_id"] == first.json()["company_id"]
    assert body["task_id"] == first.json()["task_id"]
    with SessionLocal() as s:
        assert len(s.scalars(select(Activity).where(Activity.kind == "lead_intake")).all()) == 1
        assert len(s.scalars(select(Task)).all()) == 1
    changed = site.post("/api/intake/lead", json={**LEAD, "note": "رسالة أخرى"})
    assert changed.status_code == 201 and changed.json()["duplicate"] is False


def _pending(company_id: str) -> list[dict[str, Any]]:
    with SessionLocal() as s:
        return list((s.get(Company, company_id).research_json or {}).get("_intake_pending") or [])


def test_merge_adds_the_submitted_channels_and_dismiss_clears_the_flag(
    site: TestClient, admin: TestClient, operator: TestClient
) -> None:
    first = site.post("/api/intake/lead", json=LEAD).json()
    cid = first["company_id"]
    site.post(
        "/api/intake/lead", json={"company_name": "x", "phone": "0551234000", "email": "new@ofuq.example"}
    )
    site.post(
        "/api/intake/lead",
        json={"company_name": "شركة الأفق العقارية", "contact_name": "خالد", "phone": "0557770001"},
    )
    pending = _pending(cid)
    assert [p["matched_by"] for p in pending] == ["phone", "name"]
    detail = admin.get(f"/api/companies/{cid}").json()
    assert len(detail["research_json"]["_intake_pending"]) == 2  # what the «طلب من الموقع» card reads

    # «دمج» into the matched contact: the new e-mail joins it, the known phone is skipped
    r = operator.post(
        f"/api/companies/{cid}/intake/merge",
        json={"entry_id": pending[0]["id"], "contact_id": first["contact_id"]},
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["added_channels"] == ["new@ofuq.example"] and out["pending"] == 1
    assert out["skipped_channels"] == [
        {"value": "+966551234000", "reason": "exists", "contact_id": first["contact_id"]}
    ]
    # «دمج» as a new contact (the submitted name)
    out = operator.post(f"/api/companies/{cid}/intake/merge", json={}).json()
    assert (
        out["created_contact"] is True and out["added_channels"] == ["+966557770001"] and out["pending"] == 0
    )
    with SessionLocal() as s:
        khalid = s.get(Contact, out["contact_id"])
        assert khalid.full_name == "خالد" and khalid.company_id == cid and khalid.source == "website"
        values = sorted(s.scalars(select(ContactChannel.value_normalized)))
        assert values == ["+966551234000", "+966557770001", "new@ofuq.example", "sami@ofuq.example"]
        tag = s.scalar(select(Tag).where(Tag.name == "موقع"))
        assert s.scalar(select(EntityTag).where(EntityTag.entity_id == cid, EntityTag.tag_id == tag.id))
    assert "_intake_pending" not in (admin.get(f"/api/companies/{cid}").json()["research_json"] or {})
    r = operator.post(f"/api/companies/{cid}/intake/merge", json={})
    assert r.status_code == 404 and err(r) == "no_intake_pending"

    # «تجاهل»: the flag goes, nothing else changes
    site.post(
        "/api/intake/lead", json={"company_name": "x", "email": "sami@ofuq.example", "phone": "0551110000"}
    )
    assert len(_pending(cid)) == 1
    r = operator.post(f"/api/companies/{cid}/intake/dismiss", json={})
    assert r.status_code == 200 and r.json()["pending"] == 0
    assert _pending(cid) == []
    with SessionLocal() as s:
        assert (
            s.scalar(select(ContactChannel).where(ContactChannel.value_normalized == "+966551110000")) is None
        )


def test_merge_into_a_contact_of_another_company_is_refused(site: TestClient, admin: TestClient) -> None:
    first = site.post("/api/intake/lead", json=LEAD).json()
    other = admin.post("/api/companies", json={"name": "شركة أخرى"}).json()
    stranger = admin.post("/api/contacts", json={"company_id": other["id"], "full_name": "غريب"}).json()
    site.post("/api/intake/lead", json={"company_name": "شركة الأفق العقارية", "phone": "0557770002"})
    r = admin.post(f"/api/companies/{first['company_id']}/intake/merge", json={"contact_id": stranger["id"]})
    assert r.status_code == 422 and err(r) == "invalid_contact"


def test_tokens_cannot_review_website_requests(admin: TestClient, app: Any) -> None:
    writer = bearer(app, make_token(admin, name="كتابة", scopes=["write"])["token"])
    company = admin.post("/api/companies", json={"name": "شركة"}).json()
    for action in ("merge", "dismiss"):
        r = writer.post(f"/api/companies/{company['id']}/intake/{action}", json={})
        assert r.status_code == 403 and err(r) == "token_forbidden"
