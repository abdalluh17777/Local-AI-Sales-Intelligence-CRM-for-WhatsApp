"""Normalisation rules (ported from the old CRM's tests/test_utils.py and extended)."""

from __future__ import annotations

from datetime import datetime

import pytest

from app.core.normalize import (
    classify_phone,
    email_url,
    fts_query,
    fts_text,
    is_valid_email,
    normalize_arabic,
    normalize_company_name,
    normalize_digits,
    normalize_header,
    normalize_phone,
    normalize_saudi_phone,
    normalize_url,
    normalize_url_domain,
    parse_excel_datetime,
    phone_search_forms,
    split_multi_phone,
    strip_article,
    whatsapp_url,
)


# ---- ported from the old CRM ----------------------------------------------------------------------------
def test_arabic_company_normalization_is_deterministic_and_conservative() -> None:
    assert normalize_company_name("  شـركةُ الإعمار،  العقارية  ") == "شركة الاعمار العقارية"
    assert normalize_company_name("ACME-Real Estate") == "acme real estate"
    assert normalize_company_name("شركة ألف") != normalize_company_name("مؤسسة ألف")
    assert normalize_header("Company_Name - ") == "companyname"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("0551234567", "+966551234567"),
        ("+966 55 123 4567", "+966551234567"),
        ("00966-55-123-4567", "+966551234567"),
        ("+966 055 123 4567", "+966551234567"),
        ("٥٥١٢٣٤٥٦٧", "+966551234567"),
        ("+20 10 1234 5678", "+201012345678"),
        (551234567.0, "+966551234567"),
    ],
)
def test_phone_normalization_ported(raw: object, expected: str) -> None:
    assert normalize_phone(raw) == expected


def test_multiple_phone_extraction_and_action_link() -> None:
    assert split_multi_phone("0551234567 / 011 234 5678\n+20 10 1234 5678") == [
        "0551234567",
        "011 234 5678",
        "+20 10 1234 5678",
    ]
    assert whatsapp_url("0551234567") == "https://wa.me/966551234567"
    assert whatsapp_url("not a phone") is None


def test_safe_urls_and_domain_normalization() -> None:
    assert normalize_url("example.com/contact") == "https://example.com/contact"
    assert normalize_url("HTTPS://WWW.Example.com/a?q=1") == "https://WWW.Example.com/a?q=1"
    assert normalize_url_domain("https://WWW.Example.com/path/") == "example.com"
    assert normalize_url_domain("example.com:8080/path") == "example.com"
    assert normalize_url("javascript:alert(1)") is None
    assert normalize_url("data:text/html,hello") is None
    assert normalize_url("https://user:pass@example.com") is None
    assert normalize_url("https://exa mple.com") is None


def test_email_link_is_validated() -> None:
    assert email_url(" SALES@Example.COM ") == "mailto:sales@example.com"
    assert email_url("missing-at.example.com") is None


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (datetime(2026, 8, 7, 14, 30), datetime(2026, 8, 7, 14, 30)),
        ("2026-08-07T14:30:00", datetime(2026, 8, 7, 14, 30)),
        ("07/08/2026 14:30", datetime(2026, 8, 7, 14, 30)),
        ("٠٧/٠٨/٢٠٢٦", datetime(2026, 8, 7)),
        ("7 August 2026", datetime(2026, 8, 7)),
        ("7 أغسطس 2026", datetime(2026, 8, 7)),
        (1, datetime(1899, 12, 31)),
        (46_241, datetime(2026, 8, 7)),
    ],
)
def test_excel_date_parsing(value: object, expected: datetime) -> None:
    assert parse_excel_datetime(value) == expected


def test_bad_date_values_return_none() -> None:
    assert parse_excel_datetime(0) is None
    assert parse_excel_datetime(float("nan")) is None
    assert parse_excel_datetime("not a date") is None


# ---- Saudi phones ---------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("0550004040", "+966550004040"),
        ("550004040", "+966550004040"),
        ("+966550004040", "+966550004040"),
        ("00966550004040", "+966550004040"),
        ("966550004040", "+966550004040"),
        ("055 000 4040", "+966550004040"),
        ("055-000-4040", "+966550004040"),
        ("٠٥٥٠٠٠٤٠٤٠", "+966550004040"),
        ("+٩٦٦ ٥٥ ٠٠٠ ٤٠٤٠", "+966550004040"),
        ("920000511", "+966920000511"),
        ("9200 00511", "+966920000511"),
        ("8001000444", "+9668001000444"),
        ("0112345678", "+966112345678"),
        ("(013) 812 3456", "+966138123456"),
        ("017 222 3333", "+966172223333"),
        ("جوال: 0550004040", "+966550004040"),
    ],
)
def test_normalize_saudi_phone(raw: str, expected: str) -> None:
    assert normalize_saudi_phone(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "",
        None,
        "12345",
        "0558",
        "abc",
        "+966 55 1234",
        "0550004040 / 0500002391",
        "+20 10 1234 5678",
        "05500040401",
    ],
)
def test_normalize_saudi_phone_rejects(raw: object) -> None:
    assert normalize_saudi_phone(raw) is None


@pytest.mark.parametrize(
    ("e164", "kind"),
    [
        ("+966550004040", "mobile"),
        ("+966500002391", "mobile"),
        ("+966920000511", "unified920"),
        ("+966112345678", "landline"),
        ("+966138123456", "landline"),
        ("+9668001000444", "tollfree"),
        ("+201012345678", "other"),
        (None, "other"),
    ],
)
def test_classify_phone(e164: str | None, kind: str) -> None:
    assert classify_phone(e164) == kind


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("+966556660755 / 920000511", ["+966556660755", "920000511"]),
        ("0550004040 / 0500002391", ["0550004040", "0500002391"]),
        ("0550004040 0500002391", ["0550004040", "0500002391"]),
        ("0550004040، 0500002391", ["0550004040", "0500002391"]),
        ("0550004040 او 0500002391", ["0550004040", "0500002391"]),
        ("0550004040\n0550004040", ["0550004040"]),
        ("", []),
    ],
)
def test_split_multi_phone(raw: str, expected: list[str]) -> None:
    assert split_multi_phone(raw) == expected


def test_phone_search_forms() -> None:
    assert phone_search_forms("+966550004040") == ["966550004040", "0550004040", "550004040"]
    assert phone_search_forms(None) == []


# ---- Arabic text ------------------------------------------------------------------------------------------
def test_normalize_arabic_variants() -> None:
    assert normalize_arabic("أحمد إبراهيم آل") == "احمد ابراهيم ال"
    assert normalize_arabic("مستشفى") == "مستشفي"
    assert normalize_arabic("شركةٌ") == "شركة"  # ta marbuta kept, diacritics stripped
    assert normalize_arabic("الرياض ١٢٣") == "الرياض 123"
    assert normalize_arabic("  A   B ") == "a b"
    assert normalize_digits("٠١٢٣٤٥٦٧٨٩") == "0123456789"


def test_article_stripping_and_fts_text() -> None:
    assert strip_article("الرياض") == "رياض"
    assert strip_article("والبستان") == "بستان"
    assert strip_article("الله") == "الله"  # too short to strip
    assert fts_text("شركة البستان") == "شركه البستان بستان"  # index text folds ة -> ه
    assert fts_query("سليمان") == '"سليمان"*'
    assert fts_query("الرياض") == '"رياض"*'
    assert fts_query("055 000 4040") == '"966550004040"*'
    assert fts_query("   ") is None


@pytest.mark.parametrize(
    ("value", "ok"),
    [
        ("sales@example.com", True),
        (" A@B.EXAMPLE ", True),
        ("a@b", False),
        ("no-at.example.com", False),
        ("a b@c.com", False),
    ],
)
def test_is_valid_email(value: str, ok: bool) -> None:
    assert is_valid_email(value) is ok
