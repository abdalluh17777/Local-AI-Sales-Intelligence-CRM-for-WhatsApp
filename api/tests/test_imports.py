"""import wizard (analysis, mapping, preview, duplicates, commit, update mode, reference workbook)."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.services import backups as backups_service
from app.services import imports as imports_service
from tests.conftest import err
from tests.helpers import company, contact, upload_workbook, workbook_bytes

HEADERS = [
    "ID",
    "اسم الشركة",
    "المدينة",
    "الهاتف العام",
    "البريد الإلكتروني",
    "الموقع/صفحة التواصل",
    "رقم التأهيل/الرخصة",
    "التصنيف المدقق",
    "درجة الملاءمة",
    "تاريخ التدقيق",
    "المخاطر قبل التواصل",
]


def rows() -> list[list[Any]]:
    return [
        [
            1,
            "شركة الأساس العقارية",
            "الرياض",
            "0555000001 / 920001234",
            "info@asas.example",
            "https://asas.example/",
            "LIC-1",
            "A1 — مطابق جدًا | تواصل فوري",
            88,
            datetime(2026, 7, 31),
            "لا يوجد",
        ],
        [
            2,
            "شركة المدى",
            "جدة",
            "0125550100",
            None,
            "mada.example",
            "LIC-2",
            "E — مؤسسي/كبير | مسار لاحق",
            "71%",
            "2026-07-30",
            None,
        ],
        [
            3,
            "مؤسسة النخبة",
            "الدمام",
            None,
            "sales@nokhba.example",
            None,
            "LIC-3",
            "X — مستبعد",
            12,
            None,
            "مخاطر",
        ],
    ]


def commit(client: TestClient, import_id: str, **body: Any) -> dict[str, Any]:
    r = client.post(f"/api/imports/{import_id}/commit", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def companies_by_ref(client: TestClient) -> dict[str, dict[str, Any]]:
    items = client.get("/api/companies?page_size=200").json()["items"]
    return {str((c["research_json"] or {}).get("source_ref")): c for c in items}


# ---- analysis and mapping ---------------------------------------------------------------------------------
def test_upload_detects_sheet_header_row_and_mapping(admin: TestClient, settings: Settings) -> None:
    data = workbook_bytes(
        ["Company Name", "Phone", "Score", "City", "Website", "E-mail", "ID", "Notes"],
        [["Acme", "0555000000", 88, "Riyadh", "acme.example", "a@acme.example", 7, "follow up"]],
        sheet="Companies",
        preamble=[["Target list"], [None]],
    )
    a = upload_workbook(admin, data, "قائمة الشركات.xlsx")
    assert a["suggested_sheet"] == "Companies" and a["suggested_header_row"] == 3
    assert a["suggested_mapping"] == {
        "name": "Company Name",
        "general_phone": "Phone",
        "fit_score": "Score",
        "city": "City",
        "website": "Website",
        "general_email": "E-mail",
        "source_ref": "ID",
        "notes": "Notes",
    }
    sheets = {s["name"]: s for s in a["sheets"]}
    assert sheets["Companies"]["rows"] == 1 and sheets["Companies"]["score"] > sheets["Notes"]["score"]
    assert a["sample_rows"][0]["Company Name"] == "Acme" and a["sample_rows"][0]["_row"] == 4
    assert {f["key"] for f in a["target_fields"]} >= {"name", "license_no", "audit_class", "source_ref"}
    stored = list((Path(settings.data_dir) / "imports").glob(f"{a['import_id']}_*.xlsx"))
    assert len(stored) == 1 and stored[0].name.endswith("قائمة_الشركات.xlsx")
    imp = admin.get(f"/api/imports/{a['import_id']}").json()
    assert imp["status"] == "uploaded" and imp["file_name"] == "قائمة_الشركات.xlsx"


def test_synonym_mapping_arabic_and_english() -> None:
    mapping = imports_service.suggest_mapping(
        [
            "اسم الشركة",
            "City",
            "رقم الهاتف",
            "E-mail",
            "Website",
            "LinkedIn",
            "Priority",
            "Score",
            "Targeting Decision",
            "Classification",
            "رقم الرخصة",
            "حالة تأهيل وافي",
            "فئة الجهة المدققة",
            "Audit Date",
            "المعرف",
            "غير معروف",
        ]
    )
    assert mapping == {
        "name": "اسم الشركة",
        "city": "City",
        "general_phone": "رقم الهاتف",
        "general_email": "E-mail",
        "website": "Website",
        "linkedin": "LinkedIn",
        "priority": "Priority",
        "fit_score": "Score",
        "targeting_decision": "Targeting Decision",
        "audit_class": "Classification",
        "license_no": "رقم الرخصة",
        "license_status": "حالة تأهيل وافي",
        "category": "فئة الجهة المدققة",
        "audit_date": "Audit Date",
        "source_ref": "المعرف",
    }


def test_value_parsers() -> None:
    assert imports_service.parse_audit_class("A1 — مطابق جدًا | تواصل فوري") == "A1"
    assert imports_service.parse_audit_class("a2-مطابق قوي") == "A2"
    assert imports_service.parse_audit_class("E — مؤسسي/كبير") == "E"
    assert imports_service.parse_audit_class("X") == "X"
    assert (
        imports_service.parse_audit_class("Bravo") is None and imports_service.parse_audit_class(None) is None
    )
    assert imports_service.json_value(44195, as_date=True) == "2020-12-30"
    assert imports_service.json_value(datetime(2026, 7, 31)) == "2026-07-31"
    assert imports_service.json_value(12.0) == 12 and imports_service.json_value("  x ") == "x"
    assert imports_service.normalize_license(" Lic-١٢٣ ") == "lic123"
    assert imports_service.parse_score("٨٨٪".replace("٪", "%")) == 88.0


def test_upload_validation(admin: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    r = admin.post("/api/imports/upload", files={"file": ("leads.csv", b"a,b", "text/csv")})
    assert err(r) == "invalid_file_type"
    r = admin.post(
        "/api/imports/upload", files={"file": ("leads.xlsx", b"not a zip", "application/octet-stream")}
    )
    assert err(r) == "invalid_workbook"
    monkeypatch.setattr(imports_service, "MAX_UPLOAD_BYTES", 100)
    data = workbook_bytes(HEADERS, rows())
    r = admin.post("/api/imports/upload", files={"file": ("big.xlsx", data, "application/octet-stream")})
    assert r.status_code == 413 and err(r) == "too_large"


# ---- preview ----------------------------------------------------------------------------------------------
def test_preview_reports_validation_warnings(admin: TestClient) -> None:
    data = workbook_bytes(
        ["Company", "Email", "Score", "Audit Date", "Classification", "Phone"],
        [
            [None, "bad-address", 130, "not a date", "A1", None],
            ["Acme", "sales@example.com", 90, "2026-08-01", "Z9", "0555"],
            ["Acme", "other@example.com", "high", "01/08/2026", "B", "0555123456"],
        ],
    )
    a = upload_workbook(admin, data)
    r = admin.post(f"/api/imports/{a['import_id']}/preview", json={})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["rows_detected"] == 3 and p["valid"] == 2 and p["rejected"] == 1
    codes = {(w["row"], w["code"]) for w in p["warnings"]}
    assert (2, "missing_name") in codes
    assert {
        (3, "invalid_class"),
        (3, "invalid_phone"),
        (4, "invalid_score"),
        (3, "duplicate_in_import"),
        (4, "duplicate_in_import"),
    } <= codes
    assert all(w["message_ar"] for w in p["warnings"])
    assert p["sample_rows"][1]["name"] == "Acme"
    bad = admin.post(f"/api/imports/{a['import_id']}/preview", json={"mapping": {"city": "Company"}})
    assert err(bad) == "missing_name_mapping"
    bad = admin.post(f"/api/imports/{a['import_id']}/preview", json={"mapping": {"name": "Nope"}})
    assert err(bad) == "invalid_mapping"
    bad = admin.post(
        f"/api/imports/{a['import_id']}/preview", json={"mapping": {"name": "Company", "city": "Company"}}
    )
    assert err(bad) == "invalid_mapping"
    assert (
        err(admin.post(f"/api/imports/{a['import_id']}/preview", json={"sheet": "Nope"})) == "invalid_sheet"
    )


def test_preview_duplicate_rules(admin: TestClient) -> None:
    company(admin, name="اسم مختلف", research_json={"license_no": "LIC-9"})
    base = company(admin, name="شركة الأساس", general_phone="0555123456")
    company(admin, name="شركة الموقع", website="https://www.site.example/contact")
    company(admin, name="شركة البريد", general_email="info@mail.example")
    company(admin, name="مؤسسة الاسم")
    contact(admin, company_id=base["id"], channels=[{"value_raw": "0500000099"}])
    data = workbook_bytes(
        ["Company", "License", "Phone", "Website", "Email"],
        [
            ["شركة جديدة كلياً", "lic 9", None, None, None],
            ["شركة الاساس", None, "+966500000099", None, None],
            ["شركة الموقع", None, None, "site.example", None],
            ["شركة البريد", None, None, None, "sales@mail.example"],
            ["مؤسسة الاسم", None, None, None, None],
            ["شركة لا تطابق", None, None, None, None],
        ],
    )
    a = upload_workbook(admin, data)
    p = admin.post(f"/api/imports/{a['import_id']}/preview", json={"mode": "update_and_append"}).json()
    by_row = {d["row"]: d for d in p["duplicates"]}
    assert set(by_row) == {2, 3, 4, 5, 6}
    expect = {2: "license", 3: "name+phone", 4: "name+domain", 5: "name+email", 6: "name_only"}
    for row, reason in expect.items():
        assert by_row[row]["matches"][0]["reason"] == reason
        strength = "probable" if reason == "name_only" else "strong"
        assert by_row[row]["matches"][0]["strength"] == strength
        assert by_row[row]["default_decision"] == ("skip" if strength == "probable" else "update")
    append = admin.post(f"/api/imports/{a['import_id']}/preview", json={}).json()
    assert {d["default_decision"] for d in append["duplicates"]} == {"skip"}


# ---- commit -----------------------------------------------------------------------------------------------
def test_commit_creates_companies_contacts_tag_and_log(admin: TestClient, settings: Settings) -> None:
    a = upload_workbook(admin, workbook_bytes(HEADERS, rows()), "دفعة.xlsx")
    out = commit(admin, a["import_id"], tag="دفعة سبتمبر")
    assert (out["rows_detected"], out["rows_imported"], out["rows_skipped"], out["rows_rejected"]) == (
        3,
        3,
        0,
        0,
    )
    assert out["contacts_created"] == 3 and out["channels_created"] == 5 and out["tagged"] == 3
    assert out["backup_path"] and Path(out["backup_path"]).is_file()
    got = companies_by_ref(admin)
    asas, mada, nokhba = got["1"], got["2"], got["3"]
    assert asas["audit_class"] == "A1" and asas["fit_score"] == 88 and asas["city"] == "الرياض"
    assert (
        asas["source"] == "import"
        and asas["lifecycle_stage"] == "lead"
        and asas["website"] == "https://asas.example/"
    )
    assert asas["general_phone"] == "0555000001 / 920001234" and [t["name"] for t in asas["tags"]] == [
        "دفعة سبتمبر"
    ]
    research = asas["research_json"]
    assert set(HEADERS) <= set(research) and research["تاريخ التدقيق"] == "2026-07-31"
    assert research["source_ref"] == "1" and research["license_no"] == "LIC-1"
    assert research["التصنيف المدقق"] == "A1 — مطابق جدًا | تواصل فوري"
    assert (
        mada["audit_class"] == "E" and mada["fit_score"] == 71 and mada["website"] == "https://mada.example"
    )
    assert nokhba["audit_class"] == "X" and nokhba["general_phone"] is None
    detail = admin.get(f"/api/companies/{asas['id']}").json()
    (general,) = detail["contacts"]
    assert (
        general["full_name"] == "الرقم العام"
        and general["role"] == "عام"
        and general["is_decision_maker"] is False
    )
    channels = {(ch["kind"], ch["value_e164"] or ch["value_normalized"]) for ch in general["channels"]}
    assert channels == {
        ("mobile", "+966555000001"),
        ("unified920", "+966920001234"),
        ("email", "info@asas.example"),
    }
    assert all(ch["source"] == "import" for ch in general["channels"])
    assert next(ch for ch in general["channels"] if ch["is_primary"])["kind"] == "mobile"
    mada_contact = admin.get(f"/api/companies/{mada['id']}").json()["contacts"][0]
    assert [(ch["kind"], ch["value_e164"]) for ch in mada_contact["channels"]] == [
        ("landline", "+966125550100")
    ]
    imp = admin.get(f"/api/imports/{a['import_id']}").json()
    assert (
        imp["status"] == "completed"
        and imp["rows_imported"] == 3
        and imp["backup_path"] == out["backup_path"]
    )
    assert imp["mapping_json"]["mapping"]["name"] == "اسم الشركة" and imp["mode"] == "append"
    history = admin.get("/api/imports").json()
    assert history["total"] == 1 and history["items"][0]["id"] == a["import_id"]
    notes = admin.get("/api/notifications").json()["items"]
    assert any(n["kind"] == "import.completed" for n in notes)
    acts = admin.get(f"/api/activities?company_id={asas['id']}&kind=import").json()["items"]
    assert acts[0]["ref_id"] == a["import_id"]
    search = admin.get("/api/search?q=الأساس").json()
    assert asas["id"] in [c["id"] for c in search["companies"]]
    assert err(admin.post(f"/api/imports/{a['import_id']}/commit", json={})) == "import_already_committed"


def test_commit_append_skips_duplicates_and_existing_channels(admin: TestClient) -> None:
    existing = company(admin, name="شركة الأساس العقارية", research_json={"license_no": "LIC-1"})
    other = company(admin, name="جهة أخرى")
    contact(admin, company_id=other["id"], channels=[{"value_raw": "0125550100"}])
    a = upload_workbook(admin, workbook_bytes(HEADERS, rows()))
    out = commit(admin, a["import_id"])
    assert out["rows_imported"] == 2 and out["rows_skipped"] == 1 and out["duplicates_detected"] == 1
    assert out["channels_skipped"] == 1
    assert any(w["code"] == "channel_exists" and w["row"] == 3 for w in out["warnings"])
    assert admin.get(f"/api/companies/{existing['id']}").json()["research_json"] == {"license_no": "LIC-1"}
    mada = companies_by_ref(admin)["2"]
    assert (
        admin.get(f"/api/companies/{mada['id']}").json()["contacts"] == []
    )  # its only phone exists elsewhere


def test_update_mode_refreshes_research_only(admin: TestClient, operator: TestClient) -> None:
    first = upload_workbook(admin, workbook_bytes(HEADERS, rows()))
    commit(admin, first["import_id"])
    asas = companies_by_ref(admin)["1"]
    op_id = operator.get("/api/auth/me").json()["user"]["id"]
    tag = admin.post("/api/tags", json={"name": "مهم"}).json()
    admin.patch(f"/api/companies/{asas['id']}", json={"lifecycle_stage": "qualified", "owner_user_id": op_id})
    admin.post(
        "/api/tags/assign",
        json={"entity_type": "company", "entity_ids": [asas["id"]], "tag_ids": [tag["id"]]},
    )
    person = contact(admin, company_id=asas["id"], full_name="خالد", channels=[{"value_raw": "0566666666"}])
    changed = rows()
    changed[0][2] = "جدة"
    changed[0][3] = "0555000001 / 0555000002"
    changed[0][8] = 95
    a = upload_workbook(admin, workbook_bytes(HEADERS, changed))
    preview = admin.post(f"/api/imports/{a['import_id']}/preview", json={"mode": "update_and_append"}).json()
    assert {d["default_decision"] for d in preview["duplicates"]} == {"update"}
    out = commit(admin, a["import_id"], mode="update_and_append", tag="لن يطبق على المحدث")
    assert out["rows_updated"] == 3 and out["rows_imported"] == 0 and out["tagged"] == 0
    after = admin.get(f"/api/companies/{asas['id']}").json()
    assert (
        after["city"] == "جدة" and after["fit_score"] == 95 and after["research_json"]["درجة الملاءمة"] == 95
    )
    assert after["lifecycle_stage"] == "qualified" and after["owner_user_id"] == op_id
    assert [t["name"] for t in after["tags"]] == ["مهم"]
    names = sorted(c["full_name"] for c in after["contacts"])
    assert names == ["الرقم العام", "خالد"]
    general = next(c for c in after["contacts"] if c["full_name"] == "الرقم العام")
    assert "+966555000002" in {ch["value_e164"] for ch in general["channels"]}
    assert (
        next(c for c in after["contacts"] if c["id"] == person["id"])["channels"][0]["value_e164"]
        == "+966566666666"
    )
    assert admin.get("/api/companies").json()["total"] == 3


def test_decisions_override_defaults_and_review_mode(admin: TestClient) -> None:
    company(admin, name="مؤسسة النخبة")
    company(admin, name="شركة المدى", research_json={"license_no": "LIC-2"})
    a = upload_workbook(admin, workbook_bytes(HEADERS, rows()))
    out = commit(admin, a["import_id"], mode="review", decisions={"4": "create", "2": "skip"})
    # row 2 (new) explicitly skipped, row 3 (strong duplicate, no decision in review mode) skipped,
    # row 4 (probable name-only duplicate) created anyway
    assert out["rows_imported"] == 1 and out["rows_skipped"] == 2
    assert sum(1 for c in admin.get("/api/companies").json()["items"] if c["name"] == "مؤسسة النخبة") == 2


def test_commit_failure_rolls_back_and_marks_failed(
    admin: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    a = upload_workbook(admin, workbook_bytes(HEADERS, rows()))

    def boom(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("disk full")

    monkeypatch.setattr(imports_service, "_add_general_contact", boom)
    with pytest.raises(RuntimeError):
        admin.post(f"/api/imports/{a['import_id']}/commit", json={})
    assert admin.get("/api/companies").json()["total"] == 0
    imp = admin.get(f"/api/imports/{a['import_id']}").json()
    assert imp["status"] == "failed" and "disk full" in imp["error"]


def test_analysis_endpoint_and_unknown_import(admin: TestClient) -> None:
    a = upload_workbook(admin, workbook_bytes(HEADERS, rows()))
    again = admin.get(f"/api/imports/{a['import_id']}/analysis").json()
    assert again["suggested_mapping"] == a["suggested_mapping"] and again["headers"] == HEADERS
    assert admin.get("/api/imports/NOPE").status_code == 404
    assert admin.post("/api/imports/NOPE/preview", json={}).status_code == 404


def test_cli_import_leads_backup_and_restore_args(settings: Settings, tmp_path: Path) -> None:
    import sqlite3

    from app import cli
    from app.core.config import set_settings
    from app.db import session as db_session

    source = tmp_path / "cli leads.xlsx"
    source.write_bytes(workbook_bytes(HEADERS, rows()))
    set_settings(settings)
    try:
        assert cli.main(["import-leads", str(source), "--tag", "سطر الأوامر"]) == 0
        assert cli.main(["backup", "--reason", "cli"]) == 0
        assert cli.main(["restore"]) == 2
        assert cli.main(["import-leads", str(tmp_path / "missing.xlsx")]) == 2
    finally:
        db_session.dispose()
        set_settings(Settings())
    conn = sqlite3.connect(settings.db_path)
    try:
        assert conn.execute("SELECT COUNT(*) FROM companies").fetchone()[0] == 3
        tagged = conn.execute(
            "SELECT COUNT(*) FROM entity_tags et JOIN tags t ON t.id = et.tag_id WHERE t.name = 'سطر الأوامر'"
        ).fetchone()[0]
        assert tagged == 3
        assert conn.execute("SELECT status, rows_imported FROM imports").fetchall() == [("completed", 3)]
    finally:
        conn.close()
    reasons = sorted(b["reason"] for b in backups_service.list_backups(settings))
    assert reasons == ["cli", "pre-import"]
