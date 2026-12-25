"""Excel import wizard, ported from the old CRM (``import_service.py`` + ``duplicate_service.py``).

Flow: ``upload`` (store + analyse: sheet scoring, header-row detection, Arabic/English synonym mapping)
-> ``preview`` (validation warnings + duplicate candidates against the database) -> ``commit`` (backup
first, then one transaction: companies created/updated, «الرقم العام» contacts from the general phone/e-mail
columns, tags, FTS, ``imports`` log row, WS event + notification).

Rules kept from the old CRM:
* aliases are explicit (no fuzzy auto-mapping); a header maps to at most one field;
* duplicates are deterministic: *strong* = same licence number, or same normalised name plus a shared phone,
  website domain or e-mail (address or domain); *probable* = same normalised name only (default: skip);
* update mode refreshes research fields only and never touches CRM fields (stage, owner, tags, user contacts);
* every original column is preserved in ``research_json`` (header -> value, dates as ISO).

Duplicates are checked against the database as it was before the import (rows inside one file are not
deduplicated against each other; they are reported as ``duplicate_in_import`` warnings).
"""

from __future__ import annotations

import logging
import math
import re
import shutil
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time
from pathlib import Path
from typing import Any, BinaryIO

import openpyxl
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.config import get_settings
from app.core.deps import Ctx, PageParams
from app.core.errors import AppError
from app.core.ids import new_id
from app.core.normalize import (
    is_blank,
    is_valid_email,
    normalize_arabic,
    normalize_company_name,
    normalize_digits,
    normalize_email,
    normalize_header,
    normalize_person_name,
    normalize_phone,
    normalize_url,
    normalize_url_domain,
    parse_excel_datetime,
    split_multi_phone,
)
from app.core.ws import hub
from app.db import fts
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.customization import Tag
from app.models.system import Import
from app.schemas.imports import (
    AnalysisOut,
    CommitIn,
    CommitOut,
    DuplicateMatchOut,
    DuplicateRowOut,
    PreviewIn,
    PreviewOut,
    RowWarning,
    SheetInfo,
    TargetFieldOut,
)
from app.services import activities, audit, backups, contacts, tags
from app.services.common import get_or_404, paginate
from app.services.notifications import notify

log = logging.getLogger("app.imports")

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
GENERAL_CONTACT_NAME = "الرقم العام"
GENERAL_CONTACT_ROLE = "عام"
FIRST_CAMPAIGN_TAG = "الحملة الأولى"
AUDIT_SHEET = "التدقيق_النهائي"
CAMPAIGN_SHEET = "الحملة_الأولى"
CAMPAIGN_RANK_HEADER = "الترتيب"
AUDIT_CLASSES = ("A1", "A2", "B", "C", "E", "X")
_AUDIT_CLASS_RE = re.compile(r"^\s*(A1|A2|B|C|E|X)(?=$|[^A-Z0-9])")
_EMAIL_SPLIT_RE = re.compile(r"[\s,;/|،؛]+")


# --------------------------------------------------------------------------------------------------------
# Target fields and synonyms
# --------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class TargetField:
    key: str
    label_ar: str
    aliases: tuple[str, ...]
    kind: str = "text"


TARGET_FIELDS: tuple[TargetField, ...] = (
    TargetField(
        "name",
        "اسم الشركة",
        (
            "Company",
            "Company Name",
            "Business Name",
            "Organization",
            "Organisation",
            "Name",
            "اسم المنشأة",
            "الشركة",
            "اسم الجهة",
            "اسم العميل",
        ),
    ),
    TargetField(
        "city",
        "المنطقة/المدينة حسب وافي",
        (
            "City",
            "Region",
            "City/Region",
            "المدينة",
            "المنطقة",
            "الموقع",
            "المدينة/المنطقة",
            "المنطقة/المدينة",
        ),
    ),
    TargetField("type", "نوع الجهة", ("Type", "Entity Type", "Company Type", "نوع الشركة", "نوع المنشأة")),
    TargetField(
        "license_no",
        "رقم التأهيل/الرخصة",
        (
            "Qualification Number",
            "License Number",
            "Licence Number",
            "License",
            "License No",
            "رقم التأهيل",
            "رقم الرخصة",
            "رقم السجل التجاري",
            "السجل التجاري",
        ),
    ),
    TargetField(
        "license_start",
        "بداية التأهيل",
        ("Qualification Start", "License Start", "Start Date", "تاريخ بداية التأهيل"),
        "date",
    ),
    TargetField(
        "license_end",
        "نهاية التأهيل",
        ("Qualification End", "License End", "End Date", "تاريخ نهاية التأهيل"),
        "date",
    ),
    TargetField(
        "license_status",
        "حالة التأهيل",
        ("Qualification Status", "License Status", "حالة تأهيل وافي", "حالة الرخصة"),
    ),
    TargetField(
        "website",
        "الموقع/صفحة التواصل",
        (
            "Website",
            "Web Site",
            "URL",
            "Contact Page",
            "الموقع الإلكتروني",
            "الموقع الالكتروني",
            "رابط الموقع",
        ),
        "url",
    ),
    TargetField(
        "general_phone",
        "الهاتف العام",
        ("Phone", "Phone Number", "Telephone", "Mobile", "الهاتف", "رقم الهاتف", "الجوال"),
        "phone",
    ),
    TargetField(
        "general_email",
        "البريد الإلكتروني",
        ("Email", "E-mail", "Email Address", "البريد", "البريد الالكتروني"),
        "email",
    ),
    TargetField(
        "linkedin",
        "قناة اجتماعية/LinkedIn",
        ("LinkedIn", "Social", "Social URL", "لينكدإن", "لينكد ان"),
        "url",
    ),
    TargetField(
        "priority", "أولوية التواصل", ("Communication Priority", "Contact Priority", "Priority", "الأولوية")
    ),
    TargetField(
        "audit_class",
        "التصنيف المدقق",
        ("Audited Classification", "Classification", "Audit Class", "Class", "التصنيف"),
        "class",
    ),
    TargetField(
        "fit_score",
        "درجة الملاءمة",
        ("Fit Score", "Score", "Lead Score", "الدرجة", "درجة الملاءمة من 100"),
        "score",
    ),
    TargetField("targeting_decision", "قرار الاستهداف", ("Targeting Decision", "Target Decision", "القرار")),
    TargetField(
        "category",
        "فئة الجهة المدققة",
        ("Audited Entity Category", "Entity Category", "Category", "فئة الجهة"),
    ),
    TargetField("audit_confidence", "ثقة التدقيق", ("Audit Confidence",)),
    TargetField("audit_reason", "سبب التصنيف المدقق", ("Audit Reason", "Classification Reason")),
    TargetField("audit_date", "تاريخ التدقيق", ("Audit Date",), "date"),
    TargetField(
        "notes",
        "ملاحظات/الخطوة التالية",
        ("Notes", "Next Step", "Research Notes", "ملاحظات", "الخطوة التالية"),
    ),
    TargetField("source_ref", "ID", ("Source ID", "Record ID", "Ref", "رقم", "المعرف", "المعرّف"), "id"),
)
FIELDS_BY_KEY = {f.key: f for f in TARGET_FIELDS}
_ALIAS_TO_KEYS: dict[str, list[str]] = defaultdict(list)
for _f in TARGET_FIELDS:
    for _alias in (_f.key, _f.label_ar, *_f.aliases):
        _norm = normalize_header(_alias)
        if _f.key not in _ALIAS_TO_KEYS[_norm]:
            _ALIAS_TO_KEYS[_norm].append(_f.key)

URL_KEYS = {"website", "linkedin"}
DATE_KEYS = {f.key for f in TARGET_FIELDS if f.kind == "date"}
NAME_HINTS = ("lead", "leads", "companies", "company", "شركات", "عملاء", "العملاء")


def canonical_key(header: Any) -> str | None:
    keys = _ALIAS_TO_KEYS.get(normalize_header(header), [])
    return keys[0] if len(keys) == 1 else None


def suggest_mapping(headers: list[str]) -> dict[str, str]:
    """Exact alias matches only (first header wins per field)."""

    mapping: dict[str, str] = {}
    for header in headers:
        key = canonical_key(header)
        if key and key not in mapping:
            mapping[key] = header
    return mapping


# --------------------------------------------------------------------------------------------------------
# Workbook reading
# --------------------------------------------------------------------------------------------------------
@dataclass
class SheetData:
    name: str
    rows: list[list[Any]]  # rows[i] = Excel row i + 1
    links: dict[tuple[int, int], str] = field(default_factory=dict)  # (row, col) 1-based -> hyperlink target


def load_workbook_data(path: Path) -> dict[str, SheetData]:
    try:
        wb = openpyxl.load_workbook(path, data_only=True)
    except Exception as exc:  # noqa: BLE001 - any parser error is a bad upload
        raise AppError("invalid_workbook", "تعذر فتح ملف Excel", 422, {"error": str(exc)[:300]}) from exc
    sheets: dict[str, SheetData] = {}
    try:
        for ws in wb.worksheets:
            data = SheetData(ws.title, [])
            for row in ws.iter_rows():
                values = []
                for cell in row:
                    values.append(cell.value)
                    link = getattr(cell, "hyperlink", None)
                    target = getattr(link, "target", None) if link else None
                    if target:
                        data.links[(cell.row, cell.column)] = str(target)
                while values and is_blank(values[-1]):
                    values.pop()
                data.rows.append(values)
            while data.rows and not data.rows[-1]:
                data.rows.pop()
            sheets[ws.title] = data
    finally:
        wb.close()
    return sheets


def _unique_headers(values: list[Any]) -> list[str]:
    out: list[str] = []
    counts: Counter[str] = Counter()
    for number, value in enumerate(values, start=1):
        base = " ".join(str(value).split()) if not is_blank(value) else f"عمود {number}"
        counts[base] += 1
        out.append(base if counts[base] == 1 else f"{base}.{counts[base] - 1}")
    return out


def _header_candidate(values: list[Any]) -> tuple[float, list[str], dict[str, str]]:
    last = max((i for i, v in enumerate(values, start=1) if not is_blank(v)), default=0)
    if not last:
        return 0.0, [], {}
    headers = _unique_headers(values[:last])
    mapping = suggest_mapping(headers)
    score = len(mapping) * 8.0
    if "name" in mapping:
        score += 70.0
    if "source_ref" in mapping:
        score += 8.0
    score += sum(k in mapping for k in ("general_phone", "general_email", "website")) * 10.0
    distinct = len({normalize_header(h) for h in headers if normalize_header(h)})
    score += min(distinct, 20) * 0.25
    if len(headers) < 2:
        score -= 25.0
    return score, headers, mapping


def detect_header_row(sheet: SheetData, max_rows: int = 12) -> int:
    best_row, best_score = 1, float("-inf")
    for number in range(1, min(max_rows, max(len(sheet.rows), 1)) + 1):
        values = sheet.rows[number - 1] if number <= len(sheet.rows) else []
        score, _, _ = _header_candidate(values)
        if score > best_score:
            best_row, best_score = number, score
    return best_row


def analyse_sheet(sheet: SheetData) -> SheetInfo:
    header_row = detect_header_row(sheet)
    values = sheet.rows[header_row - 1] if header_row <= len(sheet.rows) else []
    score, headers, mapping = _header_candidate(values)
    hint = normalize_header(sheet.name)
    if any(normalize_header(token) in hint for token in NAME_HINTS):
        score += 20.0
    data_rows = sum(1 for r in sheet.rows[header_row:] if any(not is_blank(v) for v in r))
    score += min(data_rows, 100) / 10.0
    return SheetInfo(
        name=sheet.name,
        rows=data_rows,
        cols=len(headers),
        score=round(score, 3),
        header_row=header_row,
        has_name="name" in mapping,
    )


def sheet_records(sheet: SheetData, header_row: int) -> tuple[list[str], list[tuple[int, dict[str, Any]]]]:
    """Headers of ``header_row`` and the non-blank rows below it as ``(excel_row, {header: value})``."""

    if header_row < 1 or header_row > len(sheet.rows):
        raise AppError("invalid_header_row", "صف العناوين غير صالح", 422, {"header_row": header_row})
    raw_headers = sheet.rows[header_row - 1]
    last = max((i for i, v in enumerate(raw_headers, start=1) if not is_blank(v)), default=0)
    if not last:
        raise AppError("invalid_header_row", "صف العناوين فارغ", 422, {"header_row": header_row})
    headers = _unique_headers(raw_headers[:last])
    keys = [canonical_key(h) for h in headers]
    records: list[tuple[int, dict[str, Any]]] = []
    for offset, values in enumerate(sheet.rows[header_row:], start=header_row + 1):
        record: dict[str, Any] = {}
        for col, header in enumerate(headers, start=1):
            value = values[col - 1] if col <= len(values) else None
            target = sheet.links.get((offset, col))
            key = keys[col - 1]
            if target:
                low = target.casefold()
                if key in URL_KEYS:
                    value = target
                elif key == "general_email" and low.startswith("mailto:"):
                    value = target[7:]
                elif key == "general_phone" and low.startswith("tel:"):
                    value = target[4:]
            record[header] = value
        if any(not is_blank(v) for v in record.values()):
            records.append((offset, record))
    return headers, records


# --------------------------------------------------------------------------------------------------------
# Value parsing
# --------------------------------------------------------------------------------------------------------
def json_value(value: Any, as_date: bool = False) -> Any:
    """JSON-safe research value: dates as ISO, integral floats as int, strings stripped."""

    if is_blank(value):
        return None
    if isinstance(value, datetime):
        return value.date().isoformat() if value.time() == time.min else value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, time):
        return value.isoformat()
    if as_date and isinstance(value, (int, float)) and not isinstance(value, bool):
        parsed = parse_excel_datetime(value)
        if parsed is not None:
            return json_value(parsed)
    if isinstance(value, float):
        if math.isfinite(value) and value.is_integer():
            return int(value)
        return value if math.isfinite(value) else None
    if isinstance(value, (int, bool)):
        return value
    if isinstance(value, str):
        return value.strip()
    return str(value)


def text_value(value: Any) -> str | None:
    v = json_value(value)
    if v is None:
        return None
    text = " ".join(str(v).split())
    return text or None


def parse_audit_class(value: Any) -> str | None:
    if is_blank(value):
        return None
    text = unicodedata.normalize("NFKC", normalize_digits(value)).strip().upper()
    m = _AUDIT_CLASS_RE.match(text)
    return m.group(1) if m else None


def parse_score(value: Any) -> float:
    if isinstance(value, bool):
        raise ValueError("bool")
    if isinstance(value, (int, float)):
        if not math.isfinite(float(value)):
            raise ValueError("nan")
        return float(value)
    text = normalize_digits(value).strip().replace("٬", "").replace(",", "")
    if text.endswith("%"):
        text = text[:-1].strip()
    return float(text)


def normalize_license(value: Any) -> str:
    v = json_value(value)
    if v is None:
        return ""
    text = unicodedata.normalize("NFKC", normalize_digits(v)).casefold()
    return re.sub(r"[^\w]+", "", text)


def ref_value(value: Any) -> str | None:
    v = json_value(value)
    return None if v is None else str(v).strip() or None


def split_emails(value: Any) -> list[str]:
    if is_blank(value):
        return []
    out: list[str] = []
    for part in _EMAIL_SPLIT_RE.split(str(value)):
        part = part.strip(" .;,،<>()[]")
        if part.lower().startswith("mailto:"):
            part = part[7:]
        if "@" in part:
            out.append(part)
    return out


def phone_set(raw: Any) -> set[str]:
    out = set()
    for piece in split_multi_phone(raw):
        e164 = normalize_phone(piece)
        if e164:
            out.add(e164)
    return out


# --------------------------------------------------------------------------------------------------------
# Mapping resolution and validation
# --------------------------------------------------------------------------------------------------------
@dataclass
class Prepared:
    sheet: str
    header_row: int
    headers: list[str]
    mapping: dict[str, str]
    records: list[tuple[int, dict[str, Any]]]


def resolve_mapping(headers: list[str], mapping: dict[str, str] | None) -> dict[str, str]:
    if mapping is None:
        resolved = suggest_mapping(headers)
    else:
        resolved = {}
        unknown = [k for k in mapping if k not in FIELDS_BY_KEY]
        if unknown:
            raise AppError(
                "invalid_mapping",
                "حقل هدف غير معروف في الربط",
                422,
                {"fields": unknown, "allowed": list(FIELDS_BY_KEY)},
            )
        for key, header in mapping.items():
            if is_blank(header):
                continue
            if header not in headers:
                raise AppError(
                    "invalid_mapping", "عمود غير موجود في الورقة", 422, {"field": key, "header": header}
                )
            resolved[key] = header
    if not resolved.get("name"):
        raise AppError("missing_name_mapping", "لم يتم تحديد عمود اسم الشركة", 422)
    used: dict[str, str] = {}
    for key, header in resolved.items():
        if header in used:
            raise AppError(
                "invalid_mapping",
                "لا يمكن ربط العمود نفسه بأكثر من حقل",
                422,
                {"header": header, "fields": [used[header], key]},
            )
        used[header] = key
    return resolved


def prepare(
    sheets: dict[str, SheetData], sheet: str | None, header_row: int | None, mapping: dict[str, str] | None
) -> Prepared:
    if sheet is None:
        sheet = suggested_sheet(sheets)
        if sheet is None:
            raise AppError("no_company_sheet", "لم يتم العثور على ورقة تحتوي على عمود اسم الشركة", 422)
    if sheet not in sheets:
        raise AppError(
            "invalid_sheet", "الورقة غير موجودة في الملف", 422, {"sheet": sheet, "sheets": list(sheets)}
        )
    data = sheets[sheet]
    row = header_row or detect_header_row(data)
    headers, records = sheet_records(data, row)
    return Prepared(sheet, row, headers, resolve_mapping(headers, mapping), records)


def suggested_sheet(sheets: dict[str, SheetData]) -> str | None:
    infos = [analyse_sheet(s) for s in sheets.values()]
    candidates = [i for i in infos if i.has_name]
    return max(candidates, key=lambda i: i.score).name if candidates else None


def mapped_values(record: dict[str, Any], mapping: dict[str, str]) -> dict[str, Any]:
    return {key: record.get(header) for key, header in mapping.items()}


def _warn(out: list[RowWarning], row: int, field_key: str | None, code: str, message: str) -> None:
    out.append(RowWarning(row=row, field=field_key, code=code, message_ar=message))


def validate_rows(prep: Prepared) -> tuple[list[RowWarning], set[int]]:
    """Warnings for every row; returns (warnings, rejected excel rows). Only a missing name rejects a row."""

    warnings: list[RowWarning] = []
    rejected: set[int] = set()
    names: dict[str, list[int]] = defaultdict(list)
    licenses: dict[str, list[int]] = defaultdict(list)
    for row, record in prep.records:
        values = mapped_values(record, prep.mapping)
        name = text_value(values.get("name"))
        if not name:
            rejected.add(row)
            _warn(warnings, row, "name", "missing_name", "اسم الشركة مطلوب؛ لن يُستورد هذا الصف")
            continue
        names[normalize_company_name(name)].append(row)
        lic = normalize_license(values.get("license_no"))
        if lic:
            licenses[lic].append(row)
        raw_email = values.get("general_email")
        if not is_blank(raw_email):
            emails = split_emails(raw_email)
            if not emails or not all(is_valid_email(e) for e in emails):
                _warn(
                    warnings,
                    row,
                    "general_email",
                    "malformed_email",
                    "صيغة البريد الإلكتروني تحتاج إلى مراجعة",
                )
        raw_phone = values.get("general_phone")
        if not is_blank(raw_phone):
            pieces = split_multi_phone(raw_phone)
            bad = [p for p in pieces if not normalize_phone(p)]
            if not pieces or bad:
                _warn(
                    warnings,
                    row,
                    "general_phone",
                    "invalid_phone",
                    "رقم هاتف غير صالح: " + ", ".join(bad or [str(raw_phone)]),
                )
        raw_score = values.get("fit_score")
        if not is_blank(raw_score):
            try:
                score = parse_score(raw_score)
                if not 0 <= score <= 100:
                    _warn(warnings, row, "fit_score", "score_out_of_range", "درجة الملاءمة خارج النطاق 0–100")
            except (TypeError, ValueError):
                _warn(warnings, row, "fit_score", "invalid_score", "تعذر قراءة درجة الملاءمة كرقم")
        raw_class = values.get("audit_class")
        if not is_blank(raw_class) and parse_audit_class(raw_class) is None:
            _warn(warnings, row, "audit_class", "invalid_class", "تعذر استخراج التصنيف (A1 A2 B C E X)")
        for key in DATE_KEYS:
            raw = values.get(key)
            if not is_blank(raw) and parse_excel_datetime(raw) is None:
                _warn(warnings, row, key, "invalid_date", "صيغة التاريخ تحتاج إلى مراجعة")
        for key in URL_KEYS:
            raw = values.get(key)
            if not is_blank(raw) and normalize_url(str(raw).strip()) is None:
                _warn(warnings, row, key, "invalid_url", "الرابط غير صالح وسيُحفظ في بيانات البحث فقط")
    for rows in names.values():
        if len(rows) > 1:
            for row in rows:
                _warn(warnings, row, "name", "duplicate_in_import", "اسم الشركة مكرر داخل ملف الاستيراد")
    for rows in licenses.values():
        if len(rows) > 1:
            for row in rows:
                _warn(
                    warnings,
                    row,
                    "license_no",
                    "duplicate_license_in_import",
                    "رقم التأهيل/الرخصة مكرر داخل الملف",
                )
    warnings.sort(key=lambda w: (w.row, w.field or "", w.code))
    return warnings, rejected


# --------------------------------------------------------------------------------------------------------
# Duplicate detection against the database
# --------------------------------------------------------------------------------------------------------
@dataclass
class Existing:
    id: str
    name: str
    name_normalized: str
    license: str
    phones: set[str]
    domains: set[str]
    emails: set[str]


@dataclass
class ExistingIndex:
    by_license: dict[str, list[Existing]]
    by_name: dict[str, list[Existing]]


def build_index(session: Session) -> ExistingIndex:
    companies: dict[str, Existing] = {}
    for c in session.scalars(select(Company)):
        research = c.research_json or {}
        if research.get("merged_into"):
            continue
        emails = {normalize_email(e) for e in split_emails(c.general_email) if is_valid_email(e)}
        companies[c.id] = Existing(
            id=c.id,
            name=c.name,
            name_normalized=c.name_normalized,
            license=normalize_license(research.get("license_no")),
            phones=phone_set(c.general_phone),
            domains={d for d in [normalize_url_domain(c.website)] if d},
            emails=emails,
        )
    rows = session.execute(
        select(
            Contact.company_id,
            ContactChannel.kind,
            ContactChannel.value_e164,
            ContactChannel.value_normalized,
        )
        .join(ContactChannel, ContactChannel.contact_id == Contact.id)
        .where(Contact.company_id.is_not(None))
    )
    for company_id, kind, e164, normalized in rows:
        entry = companies.get(company_id)
        if entry is None:
            continue
        if e164:
            entry.phones.add(e164)
        elif kind == "email" and normalized:
            entry.emails.add(normalized)
    by_license: dict[str, list[Existing]] = defaultdict(list)
    by_name: dict[str, list[Existing]] = defaultdict(list)
    for entry in companies.values():
        if entry.license:
            by_license[entry.license].append(entry)
        if entry.name_normalized:
            by_name[entry.name_normalized].append(entry)
    return ExistingIndex(by_license, by_name)


_REASON_RANK = {"license": 0, "name+phone": 1, "name+domain": 2, "name+email": 3, "name_only": 4}


def find_matches(index: ExistingIndex, values: dict[str, Any]) -> list[DuplicateMatchOut]:
    name_norm = normalize_company_name(text_value(values.get("name")) or "")
    lic = normalize_license(values.get("license_no"))
    phones = phone_set(values.get("general_phone"))
    website = values.get("website")
    domain = normalize_url_domain(str(website).strip()) if not is_blank(website) else ""
    emails = {normalize_email(e) for e in split_emails(values.get("general_email")) if is_valid_email(e)}
    email_domains = {e.rsplit("@", 1)[-1] for e in emails}
    found: dict[str, tuple[tuple[int, int], DuplicateMatchOut]] = {}

    def add(entry: Existing, reason: str) -> None:
        strength = "probable" if reason == "name_only" else "strong"
        same_name = 0 if entry.name_normalized == name_norm else 1
        rank = (_REASON_RANK[reason], same_name)
        current = found.get(entry.id)
        if current is None or rank < current[0]:
            found[entry.id] = (
                rank,
                DuplicateMatchOut(company_id=entry.id, name=entry.name, reason=reason, strength=strength),  # type: ignore[arg-type]
            )

    if lic:
        for entry in index.by_license.get(lic, []):
            add(entry, "license")
    if name_norm:
        for entry in index.by_name.get(name_norm, []):
            if phones & entry.phones:
                add(entry, "name+phone")
            elif domain and domain in entry.domains:
                add(entry, "name+domain")
            elif (emails & entry.emails) or (email_domains & {e.rsplit("@", 1)[-1] for e in entry.emails}):
                add(entry, "name+email")
            else:
                add(entry, "name_only")
    ordered = sorted(found.values(), key=lambda item: (item[0], item[1].name))
    return [m for _, m in ordered]


def default_decision(matches: list[DuplicateMatchOut], mode: str) -> str:
    if not matches:
        return "create"
    if matches[0].strength == "strong" and mode == "update_and_append":
        return "update"
    return "skip"


def duplicate_rows(
    prep: Prepared, rejected: set[int], index: ExistingIndex, mode: str
) -> list[DuplicateRowOut]:
    out = []
    for row, record in prep.records:
        if row in rejected:
            continue
        values = mapped_values(record, prep.mapping)
        matches = find_matches(index, values)
        if matches:
            out.append(
                DuplicateRowOut(
                    row=row,
                    name=text_value(values.get("name")) or "",
                    matches=matches,
                    default_decision=default_decision(matches, mode),  # type: ignore[arg-type]
                )
            )
    return out


# --------------------------------------------------------------------------------------------------------
# Upload, analysis, preview
# --------------------------------------------------------------------------------------------------------
def imports_dir() -> Path:
    path = Path(get_settings().data_dir) / "imports"
    path.mkdir(parents=True, exist_ok=True)
    return path


def stored_file(imp: Import) -> Path:
    rel = (imp.mapping_json or {}).get("stored_file")
    if rel:
        path = Path(get_settings().data_dir) / rel
        if path.is_file():
            return path
    matches = sorted(imports_dir().glob(f"{imp.id}_*.xlsx"))
    if not matches:
        raise AppError("import_file_missing", "ملف الاستيراد غير موجود على القرص", 410, {"import_id": imp.id})
    return matches[0]


def _sample(records: list[tuple[int, dict[str, Any]]], limit: int = 5) -> list[dict[str, Any]]:
    return [{"_row": row, **{h: json_value(v) for h, v in rec.items()}} for row, rec in records[:limit]]


def audit_sheets_present(sheets: dict[str, SheetData]) -> dict[str, bool]:
    return {AUDIT_SHEET: AUDIT_SHEET in sheets, CAMPAIGN_SHEET: CAMPAIGN_SHEET in sheets}


def analysis_for(imp: Import, sheets: dict[str, SheetData]) -> AnalysisOut:
    infos = [analyse_sheet(s) for s in sheets.values()]
    candidates = [i for i in infos if i.has_name]
    best = max(candidates, key=lambda i: i.score) if candidates else None
    headers: list[str] = []
    mapping: dict[str, str] = {}
    sample: list[dict[str, Any]] = []
    header_row = best.header_row if best else 1
    if best is not None:
        headers, records = sheet_records(sheets[best.name], best.header_row)
        mapping = suggest_mapping(headers)
        sample = _sample(records)
    return AnalysisOut(
        import_id=imp.id,
        file_name=imp.file_name,
        sheets=infos,
        suggested_sheet=best.name if best else None,
        suggested_header_row=header_row,
        headers=headers,
        suggested_mapping=mapping,
        sample_rows=sample,
        target_fields=[TargetFieldOut(key=f.key, label_ar=f.label_ar, kind=f.kind) for f in TARGET_FIELDS],
        audit_sheets=audit_sheets_present(sheets),
    )


def register_file(
    session: Session, ctx: Ctx | None, source: Path | BinaryIO, file_name: str
) -> tuple[Import, AnalysisOut]:
    """Store an .xlsx as ``data\\imports\\<import_id>_<name>.xlsx``, analyse it, create the import row."""

    from app.services.attachments import safe_name

    clean = safe_name(file_name or "import.xlsx")
    if not clean.lower().endswith(".xlsx"):
        raise AppError("invalid_file_type", "يُقبل ملف Excel بصيغة ‎.xlsx فقط", 422, {"file_name": file_name})
    import_id = new_id()
    target = imports_dir() / f"{import_id}_{clean}"
    part = target.with_name(target.name + ".part")
    try:
        size = 0
        with open(part, "wb") as out:
            if isinstance(source, Path):
                with open(source, "rb") as src:
                    shutil.copyfileobj(src, out, 1024 * 1024)
                size = part.stat().st_size
            else:
                while True:
                    chunk = source.read(1024 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > MAX_UPLOAD_BYTES:
                        raise AppError(
                            "too_large", "حجم الملف أكبر من 20 ميجابايت", 413, {"max_bytes": MAX_UPLOAD_BYTES}
                        )
                    out.write(chunk)
        if size > MAX_UPLOAD_BYTES:
            raise AppError("too_large", "حجم الملف أكبر من 20 ميجابايت", 413, {"max_bytes": MAX_UPLOAD_BYTES})
        with open(part, "rb") as fh:
            if fh.read(2) != b"PK":
                raise AppError("invalid_workbook", "الملف ليس مصنف Excel صالحاً", 422)
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)
    try:
        sheets = load_workbook_data(target)
    except AppError:
        target.unlink(missing_ok=True)
        raise
    rel = target.relative_to(Path(get_settings().data_dir)).as_posix()
    imp = Import(
        id=import_id,
        file_name=clean,
        status="uploaded",
        mapping_json={"stored_file": rel},
        created_by=ctx.user_id if ctx else None,
        updated_by=ctx.user_id if ctx else None,
    )
    session.add(imp)
    session.flush()
    analysis = analysis_for(imp, sheets)
    imp.sheet = analysis.suggested_sheet
    imp.mapping_json = {
        "stored_file": rel,
        "suggested_mapping": analysis.suggested_mapping,
        "suggested_header_row": analysis.suggested_header_row,
    }
    audit.record_ctx(
        session, ctx, "import.upload", "import", imp.id, None, {"file_name": clean, "size": size}
    )
    return imp, analysis


def get_import(session: Session, import_id: str) -> Import:
    return get_or_404(session, Import, import_id, "عملية الاستيراد")


def preview(session: Session, import_id: str, data: PreviewIn) -> PreviewOut:
    imp = get_import(session, import_id)
    sheets = load_workbook_data(stored_file(imp))
    prep = prepare(sheets, data.sheet, data.header_row, data.mapping)
    warnings, rejected = validate_rows(prep)
    duplicates = duplicate_rows(prep, rejected, build_index(session), data.mode)
    sample = []
    for row, record in prep.records[:5]:
        values = mapped_values(record, prep.mapping)
        sample.append({"_row": row, **{k: json_value(v, k in DATE_KEYS) for k, v in values.items()}})
    return PreviewOut(
        import_id=imp.id,
        sheet=prep.sheet,
        header_row=prep.header_row,
        mapping=prep.mapping,
        rows_detected=len(prep.records),
        valid=len(prep.records) - len(rejected),
        rejected=len(rejected),
        warnings=warnings,
        duplicates=duplicates,
        sample_rows=sample,
    )


# --------------------------------------------------------------------------------------------------------
# Enrichment sheets (reference workbook)
# --------------------------------------------------------------------------------------------------------
@dataclass
class Enrichment:
    audit: dict[str, dict[str, Any]] = field(default_factory=dict)
    campaign: dict[str, tuple[int | None, dict[str, Any]]] = field(default_factory=dict)


def _id_header(headers: list[str]) -> str | None:
    for h in headers:
        if normalize_header(h) == "id":
            return h
    return None


def load_enrichment(sheets: dict[str, SheetData], main_sheet: str) -> Enrichment:
    out = Enrichment()
    if AUDIT_SHEET in sheets and AUDIT_SHEET != main_sheet:
        sheet = sheets[AUDIT_SHEET]
        headers, records = sheet_records(sheet, detect_header_row(sheet))
        idh = _id_header(headers)
        if idh:
            for _, rec in records:
                ref = ref_value(rec.get(idh))
                if ref:
                    out.audit[ref] = rec
    if CAMPAIGN_SHEET in sheets and CAMPAIGN_SHEET != main_sheet:
        sheet = sheets[CAMPAIGN_SHEET]
        headers, records = sheet_records(sheet, detect_header_row(sheet))
        idh = _id_header(headers)
        rank_h = next(
            (h for h in headers if normalize_header(h) == normalize_header(CAMPAIGN_RANK_HEADER)), None
        )
        if idh:
            for _, rec in records:
                ref = ref_value(rec.get(idh))
                if not ref:
                    continue
                rank = None
                if rank_h is not None:
                    try:
                        rank = int(parse_score(rec.get(rank_h)))
                    except (TypeError, ValueError):
                        rank = None
                out.campaign[ref] = (rank, rec)
    return out


def _merge_missing(research: dict[str, Any], record: dict[str, Any], skip: set[str]) -> int:
    added = 0
    for header, value in record.items():
        if header in skip or normalize_header(header) in skip:
            continue
        v = json_value(value)
        if v is None or v == "":
            continue
        if research.get(header) in (None, ""):
            research[header] = v
            added += 1
    return added


# --------------------------------------------------------------------------------------------------------
# Commit
# --------------------------------------------------------------------------------------------------------
@dataclass
class _Counters:
    imported: int = 0
    updated: int = 0
    skipped: int = 0
    rejected: int = 0
    contacts: int = 0
    channels: int = 0
    channels_skipped: int = 0
    tagged: int = 0
    campaign_tagged: int = 0
    enriched: int = 0


def _get_or_create_tag(session: Session, ctx: Ctx, name: str) -> Tag:
    key = normalize_arabic(name)
    for tag in session.scalars(select(Tag)):
        if normalize_arabic(tag.name) == key:
            return tag
    tag = Tag(name=name, created_by=ctx.user_id, updated_by=ctx.user_id)
    session.add(tag)
    session.flush()
    audit.record_ctx(session, ctx, "tag.create", "tag", tag.id, None, {"name": tag.name})
    return tag


def _research_for(record: dict[str, Any], mapping: dict[str, str], values: dict[str, Any]) -> dict[str, Any]:
    date_headers = {mapping[k] for k in DATE_KEYS if k in mapping}
    research = {header: json_value(value, header in date_headers) for header, value in record.items()}
    ref = ref_value(values.get("source_ref"))
    if ref:
        research["source_ref"] = ref
    lic = ref_value(values.get("license_no"))
    if lic:
        research["license_no"] = lic
    return research


def _typed_fields(values: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "city" in values:
        out["city"] = (text_value(values["city"]) or "")[:100] or None
    if "type" in values:
        out["type"] = (text_value(values["type"]) or "")[:100] or None
    for key in URL_KEYS:
        if key in values:
            raw = text_value(values[key])
            out[key] = normalize_url(raw) if raw else None
    if "general_phone" in values:
        out["general_phone"] = (text_value(values["general_phone"]) or "")[:200] or None
    if "general_email" in values:
        out["general_email"] = (text_value(values["general_email"]) or "")[:320] or None
    if "audit_class" in values:
        out["audit_class"] = parse_audit_class(values["audit_class"])
    if "fit_score" in values and not is_blank(values["fit_score"]):
        try:
            out["fit_score"] = int(round(parse_score(values["fit_score"])))
        except (TypeError, ValueError):
            pass
    if "targeting_decision" in values:
        out["targeting_decision"] = (text_value(values["targeting_decision"]) or "")[:200] or None
    return out


def _parse_general_channels(
    session: Session, values: dict[str, Any], row: int, warnings: list[RowWarning], counters: _Counters
) -> list[contacts.ParsedChannel]:
    parsed: list[contacts.ParsedChannel] = []
    seen: set[str] = set()
    candidates: list[contacts.ParsedChannel] = []
    for piece in split_multi_phone(values.get("general_phone")):
        try:
            candidates += contacts.parse_channel(piece)
        except AppError:
            continue  # already reported by validate_rows
    for email in split_emails(values.get("general_email")):
        if is_valid_email(email):
            candidates.append(contacts.ParsedChannel("email", email, None, normalize_email(email)))
    for p in candidates:
        if p.value_normalized in seen:
            continue
        seen.add(p.value_normalized)
        dup = contacts.find_duplicate(session, p.value_normalized)
        if dup is not None:
            counters.channels_skipped += 1
            _warn(
                warnings,
                row,
                "general_phone" if p.value_e164 else "general_email",
                "channel_exists",
                f"وسيلة التواصل {p.value_normalized} مسجلة مسبقاً لجهة اتصال أخرى ولم تُضف",
            )
            continue
        parsed.append(p)
    return parsed


def _add_general_contact(
    session: Session, ctx: Ctx, company: Company, parsed: list[contacts.ParsedChannel], counters: _Counters
) -> None:
    if not parsed:
        return
    contact = session.scalar(
        select(Contact)
        .options(selectinload(Contact.channels))
        .where(
            Contact.company_id == company.id,
            Contact.full_name == GENERAL_CONTACT_NAME,
            Contact.role == GENERAL_CONTACT_ROLE,
        )
    )
    created = contact is None
    if contact is None:
        contact = Contact(
            company_id=company.id,
            full_name=GENERAL_CONTACT_NAME,
            name_normalized=normalize_person_name(GENERAL_CONTACT_NAME),
            role=GENERAL_CONTACT_ROLE,
            is_decision_maker=False,
            consent_status="unknown",
            source="import",
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        contact.channels = []
        session.add(contact)
        session.flush()
        counters.contacts += 1
    for p in parsed:
        contact.channels.append(
            ContactChannel(
                kind=p.kind,
                value_raw=p.value_raw,
                value_e164=p.value_e164,
                value_normalized=p.value_normalized,
                is_primary=False,
                source="import",
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
        )
        counters.channels += 1
    session.flush()
    if not any(ch.is_primary for ch in contact.channels):
        primary = next((ch for ch in contact.channels if ch.kind == "mobile"), contact.channels[0])
        primary.is_primary = True
    session.flush()
    fts.reindex_contact(session, contact)
    audit.record_ctx(
        session,
        ctx,
        "contact.create" if created else "contact.update",
        "contact",
        contact.id,
        None,
        {
            "full_name": contact.full_name,
            "company_id": company.id,
            "source": "import",
            "channels": [{"kind": p.kind, "value": p.value_normalized} for p in parsed],
        },
    )


def _decision_for(row: int, matches: list[DuplicateMatchOut], mode: str, decisions: dict[str, str]) -> str:
    explicit = decisions.get(str(row))
    if explicit:
        return explicit
    if not matches:
        return "create"
    if mode == "review":
        return "skip"
    return default_decision(matches, mode)


def check_committable(session: Session, import_id: str) -> None:
    imp = get_import(session, import_id)
    if imp.status == "completed":
        raise AppError("import_already_committed", "تم تنفيذ هذا الاستيراد مسبقاً", 409, {"import_id": imp.id})


def planned_updates(session: Session, import_id: str, data: CommitIn) -> int:
    """How many existing companies a commit would update (read only). Updates are admin-only:
    explicit «update» decisions in any mode, and strong duplicates by default in ``update_and_append``."""

    explicit = sum(1 for d in data.decisions.values() if d == "update")
    if data.mode != "update_and_append":
        return explicit
    imp = get_import(session, import_id)
    prep = prepare(load_workbook_data(stored_file(imp)), data.sheet, data.header_row, data.mapping)
    _, rejected = validate_rows(prep)
    index = build_index(session)
    count = 0
    for row, record in prep.records:
        if row in rejected:
            continue
        matches = find_matches(index, mapped_values(record, prep.mapping))
        if matches and _decision_for(row, matches, data.mode, data.decisions) == "update":
            count += 1
    return count


def commit(
    session: Session,
    ctx: Ctx,
    import_id: str,
    data: CommitIn,
    *,
    make_backup: bool = True,
    backup_path: str | None = None,
    allow_updates: bool = True,
) -> CommitOut:
    """Apply an import inside the caller's transaction (the caller commits; on error it rolls back).

    ``backup_path``: a pre-import backup the caller already took *before* acquiring the write lock (the HTTP
    route does; a zip of the attachments can take minutes, ); else ``make_backup`` takes one here.
    ``allow_updates=False`` (operators) refuses any update of an existing company with 403."""

    imp = get_import(session, import_id)
    if imp.status == "completed":
        raise AppError("import_already_committed", "تم تنفيذ هذا الاستيراد مسبقاً", 409, {"import_id": imp.id})
    path = stored_file(imp)
    sheets = load_workbook_data(path)
    prep = prepare(sheets, data.sheet, data.header_row, data.mapping)
    warnings, rejected = validate_rows(prep)
    if backup_path is None and make_backup:
        backup_path = str(backups.create("pre-import", session=session).path)
    index = build_index(session)
    merge = data.merge_audit_sheets
    present = audit_sheets_present(sheets)
    if merge is None:
        merge = any(present.values())
    enrichment = load_enrichment(sheets, prep.sheet) if merge else Enrichment()
    import_tag = _get_or_create_tag(session, ctx, data.tag.strip()) if data.tag and data.tag.strip() else None
    campaign_tag = _get_or_create_tag(session, ctx, FIRST_CAMPAIGN_TAG) if enrichment.campaign else None
    counters = _Counters()
    duplicates_log: list[dict[str, Any]] = []
    tag_targets: list[str] = []
    campaign_targets: list[str] = []
    source_label = f"استيراد: {imp.file_name}"

    for row, record in prep.records:
        if row in rejected:
            counters.rejected += 1
            continue
        values = mapped_values(record, prep.mapping)
        name = text_value(values.get("name")) or ""
        matches = find_matches(index, values)
        decision = _decision_for(row, matches, data.mode, data.decisions)
        if matches:
            duplicates_log.append(
                {"row": row, "name": name, "matches": [m.model_dump() for m in matches], "decision": decision}
            )
        if decision == "skip":
            counters.skipped += 1
            continue
        research = _research_for(record, prep.mapping, values)
        ref = research.get("source_ref")
        if ref and ref in enrichment.audit:
            if _merge_missing(research, enrichment.audit[ref], {"id"}):
                counters.enriched += 1
        rank: int | None = None
        in_campaign = bool(ref and ref in enrichment.campaign)
        if in_campaign:
            rank, campaign_record = enrichment.campaign[str(ref)]
            if rank is not None:
                research["first_campaign_rank"] = rank
            _merge_missing(research, campaign_record, {"id", normalize_header(CAMPAIGN_RANK_HEADER)})
        typed = _typed_fields(values)
        if decision == "update" and not allow_updates and matches:
            raise AppError(
                "forbidden", "تحديث الشركات الموجودة عبر الاستيراد متاح للمشرف فقط", 403, {"row": row}
            )
        if decision == "update":
            if not matches:
                counters.rejected += 1
                _warn(warnings, row, None, "update_without_match", "لا يوجد سجل مطابق يمكن تحديثه")
                continue
            company = session.get(Company, matches[0].company_id)
            assert company is not None
            before = audit.snapshot(
                company,
                (
                    "city",
                    "type",
                    "website",
                    "linkedin",
                    "general_phone",
                    "general_email",
                    "audit_class",
                    "fit_score",
                    "targeting_decision",
                    "research_json",
                ),
            )
            for key, value in typed.items():
                if value is not None:
                    setattr(company, key, value)
            company.research_json = {**(company.research_json or {}), **{k: v for k, v in research.items()}}
            company.updated_by = ctx.user_id
            session.flush()
            fts.reindex_company(session, company)
            audit.record_change(
                session,
                ctx,
                "company.import_update",
                "company",
                company.id,
                before,
                audit.snapshot(company, tuple(before)),
            )
            hub.publish_after_commit(session, "company.updated", {"id": company.id})
            counters.updated += 1
            summary = f"تحديث من {source_label}"
        else:  # create
            company = Company(
                name=name[:300],
                name_normalized=normalize_company_name(name),
                lifecycle_stage="lead",
                source="import",
                is_archived=False,
                research_json=research,
                notes_summary=text_value(values.get("notes")),
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
                **typed,
            )
            session.add(company)
            session.flush()
            fts.reindex_company(session, company)
            audit.record_ctx(
                session,
                ctx,
                "company.import_create",
                "company",
                company.id,
                None,
                {
                    "name": company.name,
                    "audit_class": company.audit_class,
                    "source_ref": ref,
                    "import_id": imp.id,
                },
            )
            hub.publish_after_commit(session, "company.created", {"id": company.id})
            counters.imported += 1
            summary = f"إنشاء من {source_label}"
            if import_tag is not None:
                tag_targets.append(company.id)
            if campaign_tag is not None and in_campaign:
                campaign_targets.append(company.id)
        channels = _parse_general_channels(session, values, row, warnings, counters)
        _add_general_contact(session, ctx, company, channels, counters)
        activities.log(
            session,
            kind="import",
            actor_user_id=ctx.user_id,
            company_id=company.id,
            summary=summary,
            payload={"import_id": imp.id, "row": row, "decision": decision},
            ref_table="imports",
            ref_id=imp.id,
        )

    if import_tag is not None and tag_targets:
        counters.tagged = tags.assign(session, ctx, "company", tag_targets, [import_tag.id])
    if campaign_tag is not None and campaign_targets:
        counters.campaign_tagged = tags.assign(session, ctx, "company", campaign_targets, [campaign_tag.id])

    imp.sheet = prep.sheet
    imp.mode = data.mode
    imp.status = "completed"
    imp.rows_detected = len(prep.records)
    imp.rows_imported = counters.imported
    imp.rows_updated = counters.updated
    imp.rows_skipped = counters.skipped
    imp.duplicates_json = duplicates_log
    imp.backup_path = backup_path
    imp.error = None
    imp.mapping_json = {
        **(imp.mapping_json or {}),
        "mapping": prep.mapping,
        "header_row": prep.header_row,
        "tag": data.tag,
        "merge_audit_sheets": merge,
        "decisions": data.decisions,
        "rows_rejected": counters.rejected,
        "contacts_created": counters.contacts,
        "channels_created": counters.channels,
        "channels_skipped": counters.channels_skipped,
        "warnings": len(warnings),
    }
    imp.updated_by = ctx.user_id
    session.flush()
    audit.record_ctx(
        session,
        ctx,
        "import.commit",
        "import",
        imp.id,
        None,
        {
            "file_name": imp.file_name,
            "sheet": imp.sheet,
            "mode": imp.mode,
            "imported": counters.imported,
            "updated": counters.updated,
            "skipped": counters.skipped,
            "rejected": counters.rejected,
        },
    )
    body = (
        f"{counters.imported} جديدة، {counters.updated} محدّثة، {counters.skipped} متجاوزة، "
        f"{counters.rejected} مرفوضة"
    )
    notify(
        session,
        None,
        "import.completed",
        f"اكتمل استيراد {imp.file_name}",
        body,
        f"/settings/imports/{imp.id}",
    )
    hub.publish_after_commit(
        session,
        "import.completed",
        {
            "import_id": imp.id,
            "rows_imported": counters.imported,
            "rows_updated": counters.updated,
            "rows_skipped": counters.skipped,
        },
    )
    return CommitOut(
        import_id=imp.id,
        status=imp.status,
        sheet=prep.sheet,
        mode=data.mode,
        rows_detected=len(prep.records),
        rows_imported=counters.imported,
        rows_updated=counters.updated,
        rows_skipped=counters.skipped,
        rows_rejected=counters.rejected,
        duplicates_detected=len(duplicates_log),
        contacts_created=counters.contacts,
        channels_created=counters.channels,
        channels_skipped=counters.channels_skipped,
        tagged=counters.tagged,
        first_campaign_tagged=counters.campaign_tagged,
        enriched_from_audit=counters.enriched,
        backup_path=backup_path,
        warnings=warnings,
    )


def mark_failed(session: Session, import_id: str, error: str) -> None:
    imp = session.get(Import, import_id)
    if imp is not None and imp.status != "completed":
        imp.status = "failed"
        imp.error = error[:2000]


def list_imports(session: Session, paging: PageParams) -> tuple[list[Import], int]:
    stmt = select(Import).order_by(Import.created_at.desc(), Import.id.desc())
    return paginate(session, stmt, paging.page, paging.page_size)


def class_counts(session: Session) -> dict[str, int]:
    rows = session.execute(
        select(Company.audit_class, func.count(Company.id))
        .where(Company.is_archived.is_(False))
        .group_by(Company.audit_class)
    )
    return {str(k): int(v) for k, v in rows}
