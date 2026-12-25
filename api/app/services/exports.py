"""Exports: companies (.xlsx / .csv with UTF-8 BOM) and contacts (.xlsx), Arabic headers, RTL sheets.

Files are written to ``data\\cache\\exports\\`` and deleted after the response is sent (background task).
"""

from __future__ import annotations

import csv
import re
from collections.abc import Iterator
from datetime import date, datetime
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.deps import PageParams
from app.core.errors import AppError
from app.core.ids import new_id
from app.core.time import RIYADH
from app.models.identity import User
from app.schemas.crm import CompanyOut, ContactOut
from app.services import companies as companies_service
from app.services import contacts as contacts_service

PAGE = 200
MAX_ROWS = 50_000

COMPANY_COLUMNS: dict[str, str] = {
    "name": "اسم الشركة",
    "legal_name": "الاسم القانوني",
    "type": "نوع الجهة",
    "city": "المدينة",
    "region": "المنطقة",
    "audit_class": "التصنيف",
    "fit_score": "درجة الملاءمة",
    "targeting_decision": "قرار الاستهداف",
    "lifecycle_stage": "مرحلة دورة الحياة",
    "website": "الموقع",
    "linkedin": "LinkedIn",
    "general_phone": "الهاتف العام",
    "general_email": "البريد العام",
    "tags": "الوسوم",
    "owner_user_id": "المسؤول",
    "source": "المصدر",
    "source_ref": "المعرف في المصدر",
    "is_archived": "مؤرشفة",
    "notes_summary": "ملخص الملاحظات",
    "created_at": "تاريخ الإنشاء",
    "updated_at": "آخر تحديث",
    "id": "معرّف النظام",
}
DEFAULT_COMPANY_COLUMNS = [
    "name",
    "city",
    "type",
    "audit_class",
    "fit_score",
    "targeting_decision",
    "lifecycle_stage",
    "website",
    "general_phone",
    "general_email",
    "tags",
    "source_ref",
    "updated_at",
    "id",
]
LIFECYCLE_AR = {
    "lead": "عميل محتمل",
    "contacted": "تم التواصل",
    "qualified": "مؤهل",
    "opportunity": "فرصة",
    "customer": "عميل",
    "lost": "مفقود",
    "excluded": "مستبعد",
}
RESERVED_RESEARCH_KEYS = {"source_ref", "license_no", "last_contact_at", "last_contact_kind", "merged_into"}
CONTACT_HEADERS = [
    ("full_name", "الاسم"),
    ("company_name", "الشركة"),
    ("role", "المنصب"),
    ("is_decision_maker", "صاحب قرار"),
    ("mobile", "الجوال"),
    ("landline", "الهاتف الأرضي"),
    ("unified920", "الرقم الموحد"),
    ("email", "البريد"),
    ("linkedin", "LinkedIn"),
    ("wa_exists", "واتساب"),
    ("consent_status", "حالة الموافقة"),
    ("preferred_channel", "القناة المفضلة"),
    ("tags", "الوسوم"),
    ("notes", "ملاحظات"),
    ("created_at", "تاريخ الإنشاء"),
    ("id", "معرّف النظام"),
]
_PHONEISH = re.compile(r"^[+\-]?[\d\s()/\-]+$")


def exports_dir() -> Path:
    path = Path(get_settings().data_dir) / "cache" / "exports"
    path.mkdir(parents=True, exist_ok=True)
    return path


def temp_path(suffix: str) -> Path:
    return exports_dir() / f"{new_id()}{suffix}"


def cell_value(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.astimezone(RIYADH).replace(tzinfo=None) if value.tzinfo else value
    if isinstance(value, bool):
        return "نعم" if value else "لا"
    if isinstance(value, (date, int, float)):
        return value
    if isinstance(value, (list, tuple)):
        return "، ".join(str(v) for v in value if v is not None)
    if isinstance(value, dict):
        return "؛ ".join(f"{k}: {v}" for k, v in value.items() if v is not None)
    return str(value)


def csv_safe(value: Any) -> str:
    """Neutralise spreadsheet formula injection while keeping phone numbers readable."""

    if value is None:
        return ""
    if isinstance(value, datetime):
        value = value.astimezone(RIYADH).strftime("%Y-%m-%d %H:%M") if value.tzinfo else value.isoformat(" ")
    text = str(cell_value(value)) if not isinstance(value, str) else value
    if text[:1] in ("=", "@", "\t", "\r") or (text[:1] in ("+", "-") and not _PHONEISH.match(text)):
        return "'" + text
    return text


def _all_companies(session: Session, filters: dict[str, Any], sort: str | None) -> list[CompanyOut]:
    out: list[CompanyOut] = []
    page = 1
    while True:
        items, total = companies_service.list_companies(session, PageParams(page, PAGE, sort), **filters)
        out += items
        if len(out) >= total or not items:
            break
        if len(out) >= MAX_ROWS:
            raise AppError("too_many_rows", "عدد السجلات أكبر من حد التصدير", 422, {"max_rows": MAX_ROWS})
        page += 1
    return out


def _company_value(c: CompanyOut, key: str, owners: dict[str, str]) -> Any:
    if key == "tags":
        return [t.name for t in c.tags]
    if key == "lifecycle_stage":
        return LIFECYCLE_AR.get(str(c.lifecycle_stage), str(c.lifecycle_stage))
    if key == "audit_class":
        return str(c.audit_class) if c.audit_class else None
    if key == "owner_user_id":
        return owners.get(c.owner_user_id or "", None)
    if key == "source_ref":
        return (c.research_json or {}).get("source_ref")
    if key == "fit_score":
        return (
            int(c.fit_score) if c.fit_score is not None and float(c.fit_score).is_integer() else c.fit_score
        )
    return getattr(c, key, None)


def company_table(
    session: Session,
    filters: dict[str, Any],
    columns: list[str] | None,
    include_research: bool,
    sort: str | None = None,
) -> tuple[list[str], Iterator[list[Any]]]:
    keys = columns or DEFAULT_COMPANY_COLUMNS
    unknown = [k for k in keys if k not in COMPANY_COLUMNS]
    if unknown:
        raise AppError(
            "invalid_columns", "أعمدة غير معروفة", 422, {"columns": unknown, "allowed": list(COMPANY_COLUMNS)}
        )
    rows = _all_companies(session, filters, sort or "name")
    owners = dict(session.execute(select(User.id, User.name)).all())
    research_keys: list[str] = []
    if include_research:
        seen: set[str] = set()
        for c in rows:
            for k in (c.research_json or {}).keys():
                # «_»-prefixed keys are operational state (last contact, website requests), not research
                if k not in seen and k not in RESERVED_RESEARCH_KEYS and not str(k).startswith("_"):
                    seen.add(k)
                    research_keys.append(k)
    headers = [COMPANY_COLUMNS[k] for k in keys] + research_keys

    def gen() -> Iterator[list[Any]]:
        for c in rows:
            research = c.research_json or {}
            yield [_company_value(c, k, owners) for k in keys] + [research.get(k) for k in research_keys]

    return headers, gen()


def contact_table(session: Session, filters: dict[str, Any]) -> tuple[list[str], Iterator[list[Any]]]:
    out: list[ContactOut] = []
    page = 1
    while True:
        items, total = contacts_service.list_contacts(session, PageParams(page, PAGE, "full_name"), **filters)
        out += items
        if len(out) >= total or not items or len(out) >= MAX_ROWS:
            break
        page += 1

    def gen() -> Iterator[list[Any]]:
        for c in out:
            by_kind: dict[str, list[str]] = {}
            for ch in c.channels:
                by_kind.setdefault(str(ch.kind), []).append(
                    ch.value_e164 or ch.value_normalized or ch.value_raw
                )
            wa = [ch for ch in c.channels if ch.wa_exists is not None]
            row: list[Any] = []
            for key, _ in CONTACT_HEADERS:
                if key in ("mobile", "landline", "unified920", "email", "linkedin"):
                    row.append(" / ".join(by_kind.get(key, [])) or None)
                elif key == "wa_exists":
                    row.append(("نعم" if any(ch.wa_exists for ch in wa) else "لا") if wa else None)
                elif key == "tags":
                    row.append([t.name for t in c.tags])
                elif key == "consent_status":
                    row.append(str(c.consent_status))
                else:
                    row.append(getattr(c, key, None))
            yield row

    return [h for _, h in CONTACT_HEADERS], gen()


def write_xlsx(headers: list[str], rows: Iterator[list[Any]], sheet_title: str) -> Path:
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_title[:31]
    ws.sheet_view.rightToLeft = True
    ws.append(headers)
    bold = Font(bold=True)
    fill = PatternFill("solid", fgColor="E8F3F1")
    widths = [len(str(h)) + 2 for h in headers]
    for cell in ws[1]:
        cell.font = bold
        cell.fill = fill
        cell.alignment = Alignment(horizontal="right", vertical="center", wrap_text=True)
    for values in rows:
        converted = [cell_value(v) for v in values]
        ws.append(converted)
        r = ws.max_row
        for i, v in enumerate(converted, start=1):
            if isinstance(v, str):
                cell = ws.cell(row=r, column=i)
                if v.startswith("="):
                    cell.data_type = "s"  # never a formula
                widths[i - 1] = min(60, max(widths[i - 1], len(v) + 2))
            elif isinstance(v, datetime):
                ws.cell(row=r, column=i).number_format = "yyyy-mm-dd hh:mm"
                widths[i - 1] = max(widths[i - 1], 17)
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = max(10, w)
    ws.freeze_panes = "A2"
    path = temp_path(".xlsx")
    wb.save(path)
    wb.close()
    return path


def write_csv(headers: list[str], rows: Iterator[list[Any]]) -> Path:
    path = temp_path(".csv")
    with open(path, "w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(headers)
        for values in rows:
            writer.writerow([csv_safe(v) for v in values])
    return path


def remove(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass
