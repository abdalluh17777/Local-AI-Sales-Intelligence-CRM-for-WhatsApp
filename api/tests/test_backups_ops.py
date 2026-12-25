"""exports, backups/restore, duplicates/merge/bulk, Today."""

from __future__ import annotations

import io
import json
import sqlite3
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.core.config import Settings
from app.core.time import RIYADH, now_utc
from app.db.session import write_session
from app.models import ContactChannel, Conversation
from app.services import backups
from tests.conftest import err
from tests.helpers import company, contact, deal, task


# ---- exports ----------------------------------------------------------------------------------------------
def test_export_companies_xlsx_with_filters_and_research(admin: TestClient, settings: Settings) -> None:
    company(
        admin,
        name="شركة ألف",
        city="الرياض",
        audit_class="A1",
        fit_score=90,
        research_json={"المخاطر قبل التواصل": "لا يوجد", "source_ref": "7"},
    )
    company(admin, name="شركة باء", city="جدة", audit_class="C", general_phone="=1+1")
    r = admin.get("/api/exports/companies.xlsx?audit_class=A1,C&research=1&sort=name")
    assert r.status_code == 200 and "spreadsheetml" in r.headers["content-type"]
    assert "filename*=UTF-8''" in r.headers["content-disposition"]
    wb = load_workbook(io.BytesIO(r.content))
    ws = wb.active
    assert ws.sheet_view.rightToLeft is True
    header = [c.value for c in ws[1]]
    assert header[:3] == ["اسم الشركة", "المدينة", "نوع الجهة"] and "المخاطر قبل التواصل" in header
    assert "source_ref" not in header  # reserved research keys are not duplicated as columns
    data = {row[0]: row for row in ws.iter_rows(min_row=2, values_only=True)}
    assert set(data) == {"شركة ألف", "شركة باء"}
    alef = dict(zip(header, data["شركة ألف"], strict=True))
    assert alef["التصنيف"] == "A1" and alef["درجة الملاءمة"] == 90 and alef["المعرف في المصدر"] == "7"
    assert alef["مرحلة دورة الحياة"] == "عميل محتمل" and alef["المخاطر قبل التواصل"] == "لا يوجد"
    baa = dict(zip(header, data["شركة باء"], strict=True))
    assert baa["الهاتف العام"] == "=1+1"  # stored as text, never a formula
    only_a1 = load_workbook(
        io.BytesIO(admin.get("/api/exports/companies.xlsx?audit_class=A1&columns=name,city").content)
    )
    assert [c.value for c in only_a1.active[1]] == ["اسم الشركة", "المدينة"] and only_a1.active.max_row == 2
    assert err(admin.get("/api/exports/companies.xlsx?columns=nope")) == "invalid_columns"
    assert list((Path(settings.data_dir) / "cache" / "exports").glob("*")) == []  # temp files removed


def test_export_companies_csv_has_bom_and_contacts_xlsx(admin: TestClient) -> None:
    c = company(admin, name="شركة الندى", general_phone="+966555000001", notes_summary="@SUM(A1)")
    contact(
        admin,
        company_id=c["id"],
        full_name="منى",
        role="مديرة",
        channels=[{"value_raw": "0555000002"}, {"value_raw": "mona@nada.example"}],
    )
    r = admin.get("/api/exports/companies.csv?columns=name,general_phone,notes_summary")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert r.content.startswith(b"\xef\xbb\xbf")
    lines = r.content.decode("utf-8-sig").splitlines()
    assert lines[0] == "اسم الشركة,الهاتف العام,ملخص الملاحظات"
    assert lines[1] == "شركة الندى,+966555000001,'@SUM(A1)"
    x = admin.get("/api/exports/contacts.xlsx")
    ws = load_workbook(io.BytesIO(x.content)).active
    header = [cell.value for cell in ws[1]]
    row = dict(zip(header, [cell.value for cell in ws[2]], strict=True))
    assert row["الاسم"] == "منى" and row["الشركة"] == "شركة الندى" and row["الجوال"] == "+966555000002"
    assert row["البريد"] == "mona@nada.example"


# ---- backups ----------------------------------------------------------------------------------------------
def test_backup_zip_contents_manifest_and_retention(
    admin: TestClient, operator: TestClient, settings: Settings
) -> None:
    c = company(admin, name="شركة النسخ")
    admin.post(
        "/api/attachments",
        data={"entity_type": "company", "entity_id": c["id"]},
        files={"file": ("ملف.txt", b"hello", "text/plain")},
    )
    (Path(settings.root) / "knowledge" / "product").mkdir(parents=True)
    (Path(settings.root) / "knowledge" / "product" / "x.md").write_text("معرفة", encoding="utf-8")
    (Path(settings.root) / "gateway" / "auth" / "acc1").mkdir(parents=True)
    (Path(settings.root) / "gateway" / "auth" / "acc1" / "creds.json").write_text("{}", encoding="utf-8")
    assert operator.post("/api/backups", json={}).status_code == 403
    r = admin.post("/api/backups", json={"reason": "manual"})
    assert r.status_code == 201, r.text
    b = r.json()
    assert (
        b["name"].startswith("crm_") and b["reason"] == "manual" and b["manifest"]["db"]["integrity"] == "ok"
    )
    assert b["manifest"]["db"]["counts"]["companies"] == 1
    path = Path(settings.backups_dir) / b["name"]
    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        assert {
            "crm.sqlite",
            "backup-manifest.json",
            "knowledge/product/x.md",
            "gateway/auth/acc1/creds.json",
        } <= names
        assert any(n.startswith("attachments/company/") and n.endswith("_ملف.txt") for n in names)
        manifest = json.loads(zf.read("backup-manifest.json"))
        assert manifest["includes"] == {"attachments": 1, "knowledge": 1, "gateway_auth": 1}
        db_copy = Path(settings.data_dir) / "check.sqlite"
        db_copy.write_bytes(zf.read("crm.sqlite"))
    conn = sqlite3.connect(db_copy)
    assert conn.execute("SELECT name FROM companies").fetchall() == [("شركة النسخ",)]
    conn.close()
    listed = admin.get("/api/backups").json()
    assert listed[0]["name"] == b["name"] and listed[0]["size"] > 0
    dl = admin.get(f"/api/backups/{b['name']}/download")
    assert dl.status_code == 200 and dl.content[:2] == b"PK"
    assert admin.get("/api/backups/..%5Csecrets.json/download").status_code == 404
    # retention keeps the newest N
    admin.put("/api/settings/backup", json={"value": {"keep": 2}})
    for _ in range(3):
        backups.create("test")
    assert len(list(Path(settings.backups_dir).glob("crm_*.zip"))) == 2


def test_backup_mirror_and_mirror_failure_notification(admin: TestClient, settings: Settings) -> None:
    mirror = Path(settings.root) / "mirror"
    admin.put("/api/settings/backup", json={"value": {"mirror_path": str(mirror)}})
    r = admin.post("/api/backups", json={})
    assert (mirror / r.json()["name"]).is_file()
    blocker = Path(settings.root) / "not-a-dir"
    blocker.write_text("x", encoding="utf-8")
    admin.put("/api/settings/backup", json={"value": {"mirror_path": str(blocker / "sub")}})
    r = admin.post("/api/backups", json={})
    assert r.status_code == 201
    notes = admin.get("/api/notifications").json()["items"]
    assert any(n["kind"] == "backup.mirror_failed" for n in notes)


def test_restore_prepare_and_cli_swap(admin: TestClient, settings: Settings) -> None:
    company(admin, name="قبل النسخة")
    b = admin.post("/api/backups", json={}).json()
    company(admin, name="بعد النسخة")
    assert admin.post(f"/api/backups/{b['name']}/restore", json={"confirm": "yes"}).status_code == 422
    assert (
        admin.post("/api/backups/crm_2000-01-01_000000.zip/restore", json={"confirm": "RESTORE"}).status_code
        == 404
    )
    r = admin.post(f"/api/backups/{b['name']}/restore", json={"confirm": "RESTORE"})
    assert r.status_code == 200, r.text
    out = r.json()
    restored = Path(out["restored_db"])
    assert restored.is_file() and out["integrity"] == "ok" and len(out["steps"]) == 3
    assert (Path(settings.backups_dir) / out["safety_backup"]).is_file()
    conn = sqlite3.connect(restored)
    assert conn.execute("SELECT name FROM companies").fetchall() == [("قبل النسخة",)]
    conn.close()
    # the CLI swap (normally with the server stopped) — run against this test's data dir
    result = backups.apply_restore(None, settings, prepared=True, force=True)
    assert result["integrity"] == "ok" and result["safety_backup"] and not restored.exists()
    conn = sqlite3.connect(settings.db_path)
    assert conn.execute("SELECT name FROM companies").fetchall() == [("قبل النسخة",)]
    conn.close()


def test_nightly_due_logic() -> None:
    at = datetime(2026, 10, 3, 2, 10, tzinfo=RIYADH)
    assert backups.nightly_due(at, "02:00", []) is True
    assert backups.nightly_due(at.replace(hour=1, minute=59), "02:00", []) is False
    assert backups.nightly_due(at, "02:00", ["crm_2026-10-03_020500.zip"]) is False
    assert (
        backups.nightly_due(at, "02:00", ["crm_2026-10-03_015900.zip", "crm_2026-10-02_020000.zip"]) is True
    )
    assert backups.nightly_due(at.astimezone(UTC), "02:00", ["crm_2026-10-03_021000_01.zip"]) is False


# ---- duplicates, merge, bulk ------------------------------------------------------------------------------
def test_duplicate_groups_by_name_license_domain_phone(admin: TestClient) -> None:
    a = company(admin, name="شركة الأفق", research_json={"license_no": "L-1"})
    b = company(admin, name="شركة الافق")
    c = company(admin, name="أفق للتطوير", research_json={"license_no": "l1"}, website="https://ufuq.example")
    d = company(admin, name="مختلفة", website="www.ufuq.example/about")
    e = company(admin, name="هاتف أول", general_phone="0555111222")
    f = company(admin, name="هاتف ثان")
    contact(admin, company_id=f["id"], channels=[{"value_raw": "+966555111222"}])
    company(admin, name="وحيدة")
    r = admin.get("/api/companies/duplicates")
    assert r.status_code == 200, r.text
    groups = {frozenset(x["id"] for x in g["companies"]): g["reasons"] for g in r.json()["groups"]}
    assert groups[frozenset({a["id"], b["id"]})] == ["name"]
    assert groups[frozenset({a["id"], c["id"]})] == ["license"]
    assert groups[frozenset({c["id"], d["id"]})] == ["domain"]
    assert groups[frozenset({e["id"], f["id"]})] == ["phone"]
    assert len(groups) == 4
    # the companies detail route still works next to /duplicates
    assert admin.get(f"/api/companies/{a['id']}").json()["name"] == "شركة الأفق"


def test_merge_repoints_relations_and_archives_duplicates(admin: TestClient) -> None:
    primary = company(admin, name="شركة الأصل", city="الرياض", research_json={"أ": "1", "مشترك": "أصل"})
    dup = company(
        admin, name="شركة الأصل المكررة", city="جدة", fit_score=80, research_json={"ب": "2", "مشترك": "مكرر"}
    )
    tag = admin.post("/api/tags", json={"name": "وسم"}).json()
    other_tag = admin.post("/api/tags", json={"name": "آخر"}).json()
    admin.post(
        "/api/tags/assign",
        json={"entity_type": "company", "entity_ids": [primary["id"], dup["id"]], "tag_ids": [tag["id"]]},
    )
    admin.post(
        "/api/tags/assign",
        json={"entity_type": "company", "entity_ids": [dup["id"]], "tag_ids": [other_tag["id"]]},
    )
    person = contact(admin, company_id=dup["id"])
    d = deal(admin, dup["id"])
    t = task(admin, company_id=dup["id"])
    n = admin.post(
        "/api/notes", json={"entity_type": "company", "entity_id": dup["id"], "body_md": "ملاحظة"}
    ).json()
    att = admin.post(
        "/api/attachments",
        data={"entity_type": "company", "entity_id": dup["id"]},
        files={"file": ("a.txt", b"x", "text/plain")},
    ).json()
    with write_session() as s:
        s.add(Conversation(company_id=dup["id"], wa_jid="966555@s.whatsapp.net"))
    r = admin.post(
        "/api/companies/merge",
        json={
            "primary_id": primary["id"],
            "duplicate_ids": [dup["id"]],
            "field_choices": {"fit_score": dup["id"]},
        },
    )
    assert r.status_code == 200, r.text
    moved = r.json()["moved"]
    assert (
        moved["contacts"] == 1 and moved["deals"] == 1 and moved["tasks"] == 1 and moved["conversations"] == 1
    )
    assert moved["notes"] == 1 and moved["attachments"] == 1 and moved["entity_tags"] == 1
    assert moved["activities"] >= 1
    p = admin.get(f"/api/companies/{primary['id']}").json()
    assert p["fit_score"] == 80 and p["city"] == "الرياض"
    assert (
        p["research_json"]["أ"] == "1"
        and p["research_json"]["ب"] == "2"
        and p["research_json"]["مشترك"] == "أصل"
    )
    assert p["research_json"]["merged_from"] == [dup["id"]]
    assert {x["name"] for x in p["tags"]} == {"وسم", "آخر"}
    assert [c["id"] for c in p["contacts"]] == [person["id"]] and p["counts"]["deals"] == 1
    assert admin.get(f"/api/deals/{d['id']}").json()["company_id"] == primary["id"]
    assert admin.get(f"/api/tasks/{t['id']}").json()["company_id"] == primary["id"]
    assert admin.get(f"/api/notes/{n['id']}").json()["entity_id"] == primary["id"]
    assert admin.get(f"/api/attachments/{att['id']}").json()["entity_id"] == primary["id"]
    gone = admin.get(f"/api/companies/{dup['id']}").json()
    assert gone["is_archived"] is True and gone["research_json"]["merged_into"] == primary["id"]
    assert admin.get("/api/companies/duplicates").json()["total"] == 0
    rows = admin.get(f"/api/audit?entity_type=company&entity_id={primary['id']}").json()["items"]
    assert any(r["action"] == "company.merge" for r in rows)
    assert (
        err(
            admin.post(
                "/api/companies/merge", json={"primary_id": primary["id"], "duplicate_ids": [primary["id"]]}
            )
        )
        == "invalid_merge"
    )
    assert (
        err(
            admin.post(
                "/api/companies/merge",
                json={
                    "primary_id": primary["id"],
                    "duplicate_ids": [dup["id"]],
                    "field_choices": {"name": "x"},
                },
            )
        )
        == "invalid_choice"
    )


def test_bulk_actions(admin: TestClient, operator: TestClient) -> None:
    ids = [company(admin, name=f"شركة {i}")["id"] for i in range(3)]
    op_id = operator.get("/api/auth/me").json()["user"]["id"]

    def bulk(action: str, value: str | None = None, target: list[str] | None = None) -> dict:
        r = admin.post("/api/companies/bulk", json={"ids": target or ids, "action": action, "value": value})
        assert r.status_code == 200, r.text
        return r.json()

    assert bulk("tag", "حملة أكتوبر")["changed"] == 3
    assert admin.get("/api/companies?tag=حملة أكتوبر").json()["total"] == 3
    assert bulk("untag", "حملة أكتوبر", ids[:1])["changed"] == 1
    assert bulk("assign_owner", op_id)["changed"] == 3
    assert {c["owner_user_id"] for c in admin.get("/api/companies").json()["items"]} == {op_id}
    assert (
        bulk("set_lifecycle", "qualified")["changed"] == 3
        and bulk("set_lifecycle", "qualified")["changed"] == 0
    )
    assert bulk("archive", target=ids[:2])["changed"] == 2
    assert admin.get("/api/companies").json()["total"] == 1
    assert bulk("unarchive", target=ids[:2])["changed"] == 2
    assert err(
        admin.post("/api/companies/bulk", json={"ids": ids, "action": "set_lifecycle", "value": "x"})
    ) == ("invalid_lifecycle")
    assert err(admin.post("/api/companies/bulk", json={"ids": ["nope"], "action": "archive"})) == "not_found"
    assert err(admin.post("/api/companies/bulk", json={"ids": ids, "action": "explode"})) == "validation"


# ---- today ------------------------------------------------------------------------------------------------
def test_today_kpis_and_lanes(admin: TestClient) -> None:
    now = now_utc()

    def iso(dt: datetime) -> str:
        return dt.astimezone(UTC).isoformat()

    a1 = company(admin, name="أولى", audit_class="A1", fit_score=70, city="الرياض")
    a1_top = company(admin, name="ثانية", audit_class="A1", fit_score=95)
    a2 = company(admin, name="ثالثة", audit_class="A2", fit_score=99)
    company(admin, name="بلا جوال", audit_class="A1")
    b = company(admin, name="فئة ب", audit_class="B", fit_score=99)
    talked = company(admin, name="محادثة", audit_class="A1")
    for c, phone in (
        (a1, "0555000101"),
        (a1_top, "0555000102"),
        (a2, "0555000103"),
        (b, "0555000104"),
        (talked, "0555000105"),
    ):
        contact(admin, company_id=c["id"], channels=[{"value_raw": phone}])
    contact(admin, company_id=a1_top["id"], full_name="جوال ثان", channels=[{"value_raw": "0555000106"}])
    with write_session() as s:
        s.add(Conversation(company_id=talked["id"], wa_jid="966555000105@s.whatsapp.net"))
        ch = s.query(ContactChannel).filter_by(value_e164="+966555000106").one()
        ch.wa_exists = True
    end_of_day = datetime.combine(
        now.astimezone(RIYADH).date() + timedelta(days=1), datetime.min.time(), tzinfo=RIYADH
    )
    due_soon = now + min(timedelta(minutes=30), (end_of_day - now) / 2)
    due = task(admin, title="مستحقة", company_id=a1["id"], due_at=iso(due_soon))
    late = task(admin, title="متأخرة", due_at=iso(now - timedelta(hours=1)))
    task(admin, title="غداً", due_at=iso(end_of_day + timedelta(hours=1)))
    d = deal(admin, a2["id"], value_sar=10000)
    deal(admin, a2["id"], value_sar=5000)
    admin.post(f"/api/deals/{d['id']}/won")
    r = admin.get("/api/today")
    assert r.status_code == 200, r.text
    t = r.json()
    assert t["date"] == now.astimezone(RIYADH).date().isoformat()
    assert t["kpis"]["due_tasks"] == 1 and t["kpis"]["overdue_tasks"] == 1
    assert t["kpis"]["deals_open"] == 1 and t["kpis"]["deals_value_open_sar"] == 5000.0
    assert t["kpis"]["companies_total"] == 6
    assert [x["id"] for x in t["lanes"]["due_tasks"]] == [due["id"]]
    assert t["lanes"]["due_tasks"][0]["company_name"] == "أولى"
    assert [x["id"] for x in t["lanes"]["overdue"]] == [late["id"]]
    # a2 became an opportunity through its deal, so only A1 leads with a mobile and no conversation remain
    lane = t["lanes"]["new_to_contact"]
    assert [x["name"] for x in lane] == ["ثانية", "أولى"] and t["kpis"]["new_to_contact"] == 2
    assert (
        lane[0]["best_channel"]["value_e164"] == "+966555000106"
        and lane[0]["best_channel"]["wa_exists"] is True
    )
    assert lane[1]["best_channel"]["kind"] == "mobile" and lane[1]["city"] == "الرياض"
    assert t["shift"] is None
    admin.post("/api/shifts/start")
    assert admin.get("/api/today").json()["shift"]["user_name"] == "المشرف"


@pytest.mark.parametrize(
    "path",
    [
        "/api/today",
        "/api/tasks/calendar.ics",
        "/api/companies/duplicates",
        "/api/exports/companies.csv",
        "/api/deals/board",
    ],
)
def test_endpoints_require_login(client: TestClient, path: str) -> None:
    assert client.get(path).status_code == 401
