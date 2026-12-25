"""quotes (numbering, VAT totals, status, HTML, PDF)."""

from __future__ import annotations

import os
from datetime import date, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.time import riyadh_today
from app.services import quotes as quotes_service
from tests.conftest import err
from tests.helpers import company, contact, deal

ITEMS = [
    {"description": "اشتراك سنوي — الخطة المحترفة", "qty": 1, "unit_price_sar": 33000},
    {"description": "تدريب إضافي", "qty": 2, "unit_price_sar": 1250.5},
]


_PHONES = iter(range(550004040, 550005040))


def _deal(admin: TestClient, **fields: object) -> dict:
    c = company(admin, name="شركة الريادة", city="الرياض")
    person = contact(
        admin,
        company_id=c["id"],
        full_name="سارة القحطاني",
        role="مديرة المشاريع",
        channels=[{"value_raw": f"0{next(_PHONES)}"}],
    )
    return deal(admin, c["id"], primary_contact_id=person["id"], **fields)


def chromium_installed() -> bool:
    root = Path(os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or (Path.home() / "AppData/Local/ms-playwright"))
    return (
        any((p / "INSTALLATION_COMPLETE").exists() for p in root.glob("chromium*"))
        if root.exists()
        else False
    )


def test_quote_totals_vat_exclusive_and_numbering(admin: TestClient) -> None:
    d = _deal(admin, plan="professional")
    r = admin.post("/api/quotes", json={"deal_id": d["id"], "items": ITEMS, "notes": "الدفع خلال 30 يوماً"})
    assert r.status_code == 201, r.text
    q = r.json()
    year = riyadh_today().year
    assert q["number"] == f"Q-{year}-0001" and q["status"] == "draft" and q["is_expired"] is False
    assert [i["line_total_sar"] for i in q["items"]] == [33000.0, 2501.0]
    t = q["totals"]
    assert t["subtotal_sar"] == 35501.0 and t["net_sar"] == 35501.0
    assert t["vat_rate"] == 0.15 and t["vat_sar"] == 5325.15 and t["total_sar"] == 40826.15
    assert t["prices_include_vat"] is False and q["valid_days"] == 30 and q["notes"] == "الدفع خلال 30 يوماً"
    assert date.fromisoformat(q["valid_until"]) == riyadh_today() + timedelta(days=30)
    q2 = admin.post("/api/quotes", json={"deal_id": d["id"], "items": ITEMS[:1]}).json()
    assert q2["number"] == f"Q-{year}-0002"


def test_quote_vat_inclusive_and_default_items(admin: TestClient) -> None:
    d = _deal(admin, plan="basic")
    q = admin.post(
        "/api/quotes", json={"deal_id": d["id"], "prices_include_vat": True, "valid_days": 14}
    ).json()
    assert len(q["items"]) == 1 and q["items"][0]["unit_price_sar"] == 15000.0
    assert "الخطة الأساسية" in q["items"][0]["description"]
    t = q["totals"]
    assert t["total_sar"] == 15000.0 and t["net_sar"] == round(15000 / 1.15, 2)
    assert t["vat_sar"] == round(15000 - round(15000 / 1.15, 2), 2) and q["valid_days"] == 14
    trial = _deal(admin, plan="trial")
    tq = admin.post("/api/quotes", json={"deal_id": trial["id"]}).json()
    assert tq["items"][0]["qty"] == 3 and tq["items"][0]["unit_price_sar"] == 1250.0
    no_value = _deal(admin, plan="enterprise")
    assert err(admin.post("/api/quotes", json={"deal_id": no_value["id"]})) == "items_required"
    assert err(admin.post("/api/quotes", json={"deal_id": "nope", "items": ITEMS})) == "invalid_deal"
    assert (
        admin.post(
            "/api/quotes",
            json={"deal_id": d["id"], "items": [{"description": "x", "qty": 0, "unit_price_sar": 1}]},
        ).status_code
        == 422
    )


def test_quote_patch_status_and_lock(admin: TestClient) -> None:
    d = _deal(admin, plan="professional")
    q = admin.post("/api/quotes", json={"deal_id": d["id"], "items": ITEMS}).json()
    r = admin.patch(f"/api/quotes/{q['id']}", json={"vat_rate": 0, "items": ITEMS[:1]})
    assert r.status_code == 200 and r.json()["totals"]["total_sar"] == 33000.0
    r = admin.post(f"/api/quotes/{q['id']}/status", json={"status": "sent"})
    assert r.json()["status"] == "sent"
    assert err(admin.patch(f"/api/quotes/{q['id']}", json={"notes": "x"})) == "quote_locked"
    assert admin.post(f"/api/quotes/{q['id']}/status", json={"status": "bogus"}).status_code == 422
    for status in ("accepted", "rejected", "expired", "draft"):
        assert admin.post(f"/api/quotes/{q['id']}/status", json={"status": status}).json()["status"] == status
    acts = admin.get(f"/api/activities?deal_id={d['id']}&kind=quote").json()["items"]
    assert len(acts) == 6 and acts[0]["payload_json"]["number"] == q["number"]
    listed = admin.get(f"/api/quotes?deal_id={d['id']}").json()
    assert [x["id"] for x in listed] == [q["id"]]


def test_quote_html_is_rtl_with_brand_contact_and_vat_text(admin: TestClient) -> None:
    admin.put("/api/settings/brand", json={"value": {"company": "معمار", "sender_name": "عبدالله"}})
    d = _deal(admin, plan="professional")
    q = admin.post("/api/quotes", json={"deal_id": d["id"], "items": ITEMS, "notes": "<b>ملاحظة</b>"}).json()
    r = admin.get(f"/api/quotes/{q['id']}/html")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    html = r.text
    assert 'dir="rtl"' in html and q["number"] in html and "شركة الريادة" in html
    assert "سارة القحطاني" in html and "+96655000" in html and "عبدالله" in html
    assert "الأسعار غير شاملة ضريبة القيمة المضافة" in html and "40,826.15" in html
    assert "<b>ملاحظة</b>" not in html and "&lt;b&gt;" in html  # autoescaped
    incl = admin.post(
        "/api/quotes", json={"deal_id": d["id"], "items": ITEMS, "prices_include_vat": True}
    ).json()
    assert "الأسعار شاملة ضريبة القيمة المضافة" in admin.get(f"/api/quotes/{incl['id']}/html").text


def test_quote_pdf_unavailable_returns_503(admin: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    d = _deal(admin, plan="basic")
    q = admin.post("/api/quotes", json={"deal_id": d["id"]}).json()

    def broken(html: str) -> bytes:
        raise quotes_service.AppError("pdf_unavailable", "تعذر إنشاء ملف PDF", 503)

    monkeypatch.setattr(quotes_service, "html_to_pdf", broken)
    r = admin.post(f"/api/quotes/{q['id']}/pdf")
    assert r.status_code == 503 and err(r) == "pdf_unavailable"
    assert admin.get(f"/api/quotes/{q['id']}").json()["pdf_path"] is None


@pytest.mark.skipif(not chromium_installed(), reason="Playwright Chromium is not installed")
def test_quote_pdf_rendered_with_chromium(admin: TestClient, settings: Settings) -> None:
    d = _deal(admin, plan="professional")
    q = admin.post("/api/quotes", json={"deal_id": d["id"], "items": ITEMS}).json()
    r = admin.post(f"/api/quotes/{q['id']}/pdf")
    assert r.status_code == 201, r.text
    att = r.json()
    assert att["entity_type"] == "deal" and att["entity_id"] == d["id"] and att["mime"] == "application/pdf"
    path = Path(settings.attachments_dir) / "quotes" / f"{q['number']}.pdf"
    assert path.is_file() and path.read_bytes()[:5] == b"%PDF-" and att["size"] == path.stat().st_size
    assert admin.get(f"/api/quotes/{q['id']}").json()["pdf_attachment_id"] == att["id"]
    dl = admin.get(f"/api/attachments/{att['id']}/download")
    assert dl.status_code == 200 and dl.content[:5] == b"%PDF-"
    acts = admin.get(f"/api/activities?deal_id={d['id']}&kind=attachment_added").json()["items"]
    assert acts and q["number"] in acts[0]["summary"]
    # re-rendering refreshes the same attachment row
    again = admin.post(f"/api/quotes/{q['id']}/pdf").json()
    assert again["id"] == att["id"]
