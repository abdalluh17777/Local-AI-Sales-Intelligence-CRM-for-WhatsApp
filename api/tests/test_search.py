"""Search over companies, research fields and conversations.

1. Only research VALUES are indexed: the keys of ``research_json`` are spreadsheet column headers
   («أساس مطابقة الهوية», «مصدر التأهيل», ...) present in every imported company, so indexing them made
   «اساس» match 903 companies. URLs, e-mail addresses, numeric-only values, ISO dates, yes/no flags and
   internal ``_keys`` are not indexed either, and one value contributes at most
   ``fts.RESEARCH_VALUE_MAX_CHARS`` characters.
2. Ta marbuta: «العامه» finds «العامة» and vice versa (companies, contacts, messages). The fold is
   search-only: ``normalize_company_name`` / ``normalize_arabic`` (dedupe, imports, stored
   ``name_normalized``) keep ة.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.normalize import (
    fts_query,
    fts_text,
    normalize_arabic,
    normalize_company_name,
    normalize_header,
    normalize_person_name,
)
from app.db import fts
from app.db.session import read_session, write_session
from app.models import Conversation, Message


def company(client: TestClient, **fields: Any) -> dict[str, Any]:
    r = client.post("/api/companies", json={"name": "شركة اختبار", **fields})
    assert r.status_code == 201, r.text
    return r.json()


def contact(client: TestClient, **fields: Any) -> dict[str, Any]:
    r = client.post("/api/contacts", json={"full_name": "محمد أحمد", **fields})
    assert r.status_code == 201, r.text
    return r.json()


def found(client: TestClient, q: str, kind: str = "companies") -> list[str]:
    body = client.get("/api/search", params={"q": q, "kinds": kind}).json()
    return [x["id"] for x in body[kind]]


def listed(client: TestClient, path: str, q: str) -> list[str]:
    body = client.get(path, params={"q": q, "page_size": 200}).json()
    return [x["id"] for x in body["items"]]


def research_tokens(company_id: str) -> set[str]:
    with read_session() as s:
        row = s.execute(
            text("SELECT research_text FROM companies_fts WHERE company_id = :id"), {"id": company_id}
        ).scalar()
    return set((row or "").split())


# ---- 1. research values only ----------------------------------------------------------------------------
def test_research_keys_are_not_indexed_only_values(admin: TestClient) -> None:
    key_only = company(
        admin,
        name="شركة النخيل",
        research_json={"أساس المشروع": "برج سكني", "مصدر التأهيل": "سجل وافي الرسمي"},
    )
    value = company(admin, name="شركة الواحة", research_json={"المشروع": "وضع الأساس للبرج"})
    for q in ("اساس", "أساس", "الأساس"):
        assert found(admin, q) == [value["id"]], q
    assert listed(admin, "/api/companies", "اساس") == [value["id"]]
    # the header words are not tokens; the values of the same company stay searchable
    tokens = research_tokens(key_only["id"])
    assert not {"اساس", "المشروع", "مشروع", "مصدر", "التاهيل", "تاهيل"} & tokens, tokens
    assert found(admin, "مصدر التأهيل") == []
    assert found(admin, "برج سكني") == [key_only["id"]]
    assert found(admin, "سجل وافي") == [key_only["id"]]


def test_research_urls_emails_dates_numbers_flags_internal_keys_not_tokens(admin: TestClient) -> None:
    research = {
        "ID": 17,
        "الموقع/صفحة التواصل": "https://www.albustan.example/ar/contact",
        "مصدر بيانات التواصل URL": "https://registry.example/x?tab=Developers | www.directory.example/d/1",
        "قناة اجتماعية/LinkedIn": "https://www.linkedin.com/company/%D8%B4%D8%B1%D9%83%D9%87",
        "موقع بلا بروتوكول": "bloom-demo.example",
        "البريد الإلكتروني": "info@albustan.example",
        "تاريخ التدقيق": "2026-07-31",
        "موعد التسليم المتوقع": "2028-01-01T00:00:00+03:00",
        "درجة الملاءمة": 88,
        "نسبة الإنجاز %": "71%",
        "الهاتف العام": "+966556660755 / 920000511",
        "رقم التأهيل/الرخصة": "524",
        "مشاريع مرقّمة متكررة": "نعم",
        "صفحة خدمة العملاء/الصيانة": "غير مثبت",
        "verified": True,
        "نشاط تأجير": "نعم: https://asas-rent.example/",
        "مؤشرات الألم العامة": "تسليم خلال 3 أشهر («مشروع الحمرا» 2027-04-29) راسلنا sales@hamra.example",
        "_intake_pending": [{"name": "طلب سري", "phone": "0551112222"}],
        "_last_contact_kind": "call",
        "قائمة": ["مجمع النرجس", "https://nargis.example/"],
        "تفاصيل": {"المقاول": "مؤسسة البناء الحديث", "الرابط": "http://x.example.com"},
    }
    c = company(admin, name="شركة الحمرا", research_json=research)
    tokens = research_tokens(c["id"])
    banned = set(
        # URLs, e-mails, dates, numbers, flags, internal keys
        "https http www albustan registry tab developers com linkedin d8 bloomdemo bloom info sales hamra"
        " asas nargis example 2026 07 31 2028 01 2027 04 29 88 71 17 966556660755 920000511 524"
        " نعم غير مثبت true طلب سري 0551112222 call"
        # keys (column headers)
        " قائمه تفاصيل المقاول مقاول الرابط رابط مؤشرات موعد url بروتوكول التواصل تواصل verified id".split()
    )
    assert not banned & tokens, banned & tokens
    for good in ("تسليم", "الحمرا", "حمرا", "مجمع", "النرجس", "نرجس", "مؤسسه", "البناء", "راسلنا"):
        assert good in tokens, good
    for q in ("registry", "albustan", "2026", "524", "info", "linkedin", "طلب سري", "مثبت", "bloomdemo"):
        assert found(admin, q) == [], q
    assert found(admin, "مشروع الحمرا") == [c["id"]]
    assert found(admin, "النرجس") == [c["id"]]  # list values
    assert found(admin, "البناء الحديث") == [c["id"]]  # nested values


def test_long_research_values_are_capped(admin: TestClient) -> None:
    head = " ".join(["تمهيد"] * 150)  # 899 characters
    c = company(admin, name="شركة الدليل", research_json={"دليل النشاط": f"{head} خاتمةبعيدة"})
    tokens = research_tokens(c["id"])
    assert "تمهيد" in tokens and "خاتمهبعيده" not in tokens
    assert found(admin, "خاتمةبعيدة") == []
    capped = fts.research_search_text({"x": f"{head} خاتمةبعيدة"})
    assert len(capped) <= fts.RESEARCH_VALUE_MAX_CHARS and capped.endswith("تمهيد")


def test_research_search_text_unit() -> None:
    rst = fts.research_search_text
    assert rst(None) == ""
    assert rst({"أساس مطابقة الهوية": "أ: الاسم", "_x": "سر"}) == "أ: الاسم"
    assert rst({"a": "https://x.example/p", "b": "x@y.example", "c": "2026-10-04", "d": 5, "e": 1.5}) == ""
    assert rst({"a": "لا", "b": "no", "c": False, "d": "غير مثبت", "e": " - ", "f": None}) == ""
    assert rst({"a": ["مشروع", {"b": "برج"}], "_c": {"d": "سر"}}) == "مشروع برج"
    assert rst({"a": "نعم: https://asas-rent.example/"}) == ""
    assert (
        rst({"a": "رايفل (rivalsoft.example) — https://rivalsoft.example/app"})
        == "رايفل (rivalsoft.example) —"
    )
    assert rst({"a": "LIC-1", "b": "9 شقق سكنية"}) == "lic-1 9 شقق سكنية"
    assert rst("نص حر") == "نص حر"


def test_company_columns_stay_searchable(admin: TestClient) -> None:
    """Names, city, category, targeting decision, website domain, e-mail and phones come from columns."""

    c = company(
        admin,
        name="شركة الأساس العقارية",
        city="جدة",
        type="مطور عقاري",
        targeting_decision="مسار Enterprise لاحق",
        website="https://asas.example/",
        general_email="info@asas.example",
        general_phone="0555000001",
        research_json={"سبب التصنيف المدقق": "ملاءمة وظيفية محتملة", "فئة الجهة": "مجموعة عقارية"},
    )
    for q in (
        "الأساس",
        "جدة",
        "مطور",
        "Enterprise",
        "asas.example",
        "info",
        "0555000001",
        "ملاءمة",
        "مجموعة",
    ):
        assert found(admin, q) == [c["id"]], q


# ---- 2. ta marbuta -------------------------------------------------------------------------------------
def test_fts_text_and_query_fold_ta_marbuta() -> None:
    assert fts_text("شركة العامة") == "شركه العامه عامه"
    assert fts_query("العامة") == fts_query("العامه") == '"عامه"*'
    assert fts_query("للمقاولات العامة") == '"مقاولات"* "عامه"*'
    assert fts_text("الأساس ١٢") == "الاساس اساس 12"  # the other rules are unchanged


def test_ta_marbuta_companies_both_ways(admin: TestClient) -> None:
    a = company(admin, name="مؤسسة دارات السحاب للمقاولات العامة")
    b = company(admin, name="شركه الواجهه الحديثه")  # written with ه
    for q in ("العامه", "العامة", "عامه", "للمقاولات العامه", "مؤسسه دارات"):
        assert found(admin, q) == [a["id"]], q
    for q in ("الواجهة الحديثة", "شركة الواجهة"):
        assert found(admin, q) == [b["id"]], q
    assert listed(admin, "/api/companies", "العامه") == [a["id"]]
    assert listed(admin, "/api/companies", "الواجهة") == [b["id"]]
    # stored keys keep ة (dedupe / imports depend on them)
    assert a["name_normalized"] == "مؤسسة دارات السحاب للمقاولات العامة"
    assert b["name_normalized"] == "شركه الواجهه الحديثه"


def test_ta_marbuta_contacts_both_ways(admin: TestClient) -> None:
    f = contact(admin, full_name="فاطمة الزهراء", role="مديرة المبيعات")
    s = contact(admin, full_name="عائشه السالم")
    assert found(admin, "فاطمه", "contacts") == [f["id"]]
    assert found(admin, "مديره المبيعات", "contacts") == [f["id"]]
    assert found(admin, "عائشة", "contacts") == [s["id"]]
    assert listed(admin, "/api/contacts", "فاطمه") == [f["id"]]
    assert listed(admin, "/api/contacts", "عائشة") == [s["id"]]


def test_ta_marbuta_messages_both_ways(admin: TestClient) -> None:
    cid = company(admin, name="شركة الرسائل")["id"]
    with write_session() as s:
        conv = Conversation(company_id=cid, wa_jid="966550004040@s.whatsapp.net")
        s.add(conv)
        s.flush()
        m1 = Message(
            conversation_id=conv.id,
            direction="inbound",
            body="نرغب في زيارة الشركة العامة غدا",
            occurred_at=datetime(2026, 10, 3, 9, tzinfo=UTC),
        )
        m2 = Message(
            conversation_id=conv.id,
            direction="outbound",
            body="تم استلام الدفعه الاولى",
            occurred_at=datetime(2026, 10, 3, 10, tzinfo=UTC),
        )
        s.add_all([m1, m2])
        s.flush()
        fts.index_message(s, m1)
        fts.index_message(s, m2)
        ids = (m1.id, m2.id)
    assert found(admin, "زياره العامه", "messages") == [ids[0]]
    assert found(admin, "الدفعة الأولى", "messages") == [ids[1]]
    hit = admin.get("/api/search", params={"q": "زيارة", "kinds": "messages"}).json()["messages"][0]
    assert "<mark>" in hit["snippet"]


# ---- guard: the dedupe / import normalisers are unchanged -----------------------------------------------
GUARD = [
    # (input, normalize_company_name, normalize_arabic, normalize_header)
    (
        "مؤسسة دارات السحاب للمقاولات العامة",
        "مؤسسة دارات السحاب للمقاولات العامة",
        "مؤسسة دارات السحاب للمقاولات العامة",
        "مؤسسةداراتالسحابللمقاولاتالعامة",
    ),
    (
        "  شـركةُ الإعمار،  العقارية  ",
        "شركة الاعمار العقارية",
        "شركة الاعمار، العقارية",
        "شركةالاعمارالعقارية",
    ),
    (
        "شركة أفنان إبراق العقارية شركة شخص واحد",
        "شركة افنان ابراق العقارية شركة شخص واحد",
        "شركة افنان ابراق العقارية شركة شخص واحد",
        "شركةافنانابراقالعقاريةشركةشخصواحد",
    ),
    (
        "الأمثولة للتطوير العقاري (ALAMTHULA)",
        "الامثولة للتطوير العقاري alamthula",
        "الامثولة للتطوير العقاري (alamthula)",
        "الامثولةللتطويرالعقاريalamthula",
    ),
    ("مستشفى الرعاية ٣", "مستشفي الرعاية 3", "مستشفي الرعاية 3", "مستشفيالرعاية3"),
    (
        "شركة مثال للمقاولات عامة",
        "شركة مثال للمقاولات عامة",
        "شركة مثال للمقاولات عامة",
        "شركةمثالللمقاولاتعامة",
    ),
    (
        "Al-Madina Real_Estate Co.",
        "al madina real estate co",
        "al-madina real_estate co.",
        "almadinarealestateco",
    ),
]


@pytest.mark.parametrize(("raw", "company_key", "arabic", "header"), GUARD)
def test_dedupe_normalisers_unchanged(raw: str, company_key: str, arabic: str, header: str) -> None:
    assert normalize_company_name(raw) == company_key
    assert normalize_person_name(raw) == company_key
    assert normalize_arabic(raw) == arabic
    assert normalize_header(raw) == header


def test_stored_name_key_keeps_ta_marbuta(admin: TestClient) -> None:
    """Search folds ة/ه; the stored dedupe key does not (two companies never merge on that difference)."""

    a = company(admin, name="شركة العامة")
    b = company(admin, name="شركه العامه")
    assert (a["name_normalized"], b["name_normalized"]) == ("شركة العامة", "شركه العامه")
    assert sorted(found(admin, "العامة")) == sorted([a["id"], b["id"]])
    assert sorted(found(admin, "العامه")) == sorted([a["id"], b["id"]])
