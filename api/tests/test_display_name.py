"""company.display_name: the company name as it should read inside a customer message.

Imported names carry legal-form tails («شركة شخص واحد», «مساهمة مقفلة», «ذات مسؤولية محدودة»), English text in
parentheses and descriptive tails after a spaced dash; one source spells «للتطوير» as «لتطوير». The legal name
stays untouched in ``company.name``; ``company.display_name`` is the clean form for templates.
"""

from __future__ import annotations

import pytest

from app.campaigns import render


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("شركة كنوز الوادي للتطوير العقاري شركة شخص واحد", "شركة كنوز الوادي للتطوير العقاري"),
        ("شركة غيث المدى للتطوير والاستثمار العقاري شخص واحد", "شركة غيث المدى للتطوير والاستثمار العقاري"),
        ("شركة اوركيد الأفق العقارية شركة شخص واحد", "شركة اوركيد الأفق العقارية"),
        ("الشركة النموذجية للتعمير العقاري مساهمة مقفلة", "الشركة النموذجية للتعمير العقاري"),
        ("شركة رايات للتطوير العقاري مساهمه مقفله", "شركة رايات للتطوير العقاري"),
        (
            "شركة سالم وماجد المثال الاستثمارية شركة مساهمة غير مدرجة",
            "شركة سالم وماجد المثال الاستثمارية",
        ),
        ("شركة المثال العقارية ذات مسؤولية محدودة", "شركة المثال العقارية"),
        (
            "شركة المسار المثالي للتطوير والاستثمار العقاري شركة مساهمة سعودية مقفلة",
            "شركة المسار المثالي للتطوير والاستثمار العقاري",
        ),
        ("شركة قمم العقارية مساهمة مدرجة", "شركة قمم العقارية"),
        ("شركة النماذج الفضية المحدودة شخص واحد", "شركة النماذج الفضية المحدودة"),
        ("شركة نامق للتطوير والاستثمار العقاري شخص واحد قابضة", "شركة نامق للتطوير والاستثمار العقاري"),
        ("شركة بذرة الاولى العقارية شركة مساهمة من", "شركة بذرة الاولى العقارية"),
        ("شركة وارف العقارية مساهمة مبسطة", "شركة وارف العقارية"),
        ("شركة رفادة المحدودة شركة ذات المسؤولية محدودة", "شركة رفادة المحدودة"),
        ("شركة سكن بلس العقارية شركة شخص واحد للتطوير والاستثمار العقاري", "شركة سكن بلس العقارية"),
        (
            "الشركة النموذجية لخدمات الاسكان شركة شخص واحد النموذجية لخدمات الاسكان",
            "الشركة النموذجية لخدمات الاسكان",
        ),
        ("شركة دعائم الإنشاء للمقاولات العامة ذات مسؤولية محدودة من", "شركة دعائم الإنشاء للمقاولات العامة"),
        ("شركة المساهمة العقارية", "شركة المساهمة العقارية"),
        ("مجمع طل السكني - قرية طل الزراعية (Tal Compound / Tal Farm Village)", "مجمع طل السكني"),
        ("نوفا العقارية (Demo) — تطوير سكني في النرجس", "نوفا العقارية"),
        ("واثق لتطوير العقاري", "واثق للتطوير العقاري"),
        ("شركة باحة المشاريع للتطوير العقاري", "شركة باحة المشاريع للتطوير العقاري"),
        ("مؤسسة آفاق للتطوير العقاري", "مؤسسة آفاق للتطوير العقاري"),
        ("  شركة  ساكن   العقارية  ", "شركة ساكن العقارية"),
        ("(Only Latin)", "(Only Latin)"),
        ("", ""),
        (None, ""),
    ],
)
def test_display_name(raw, expected):
    assert render.display_name(raw) == expected


def test_display_name_keeps_hyphenated_words():
    assert render.display_name("شركة آل-سعيد العقارية") == "شركة آل-سعيد العقارية"


def test_context_exposes_display_name_and_keeps_legal_name():
    ctx = render.build_context({"name": "شركة كنوز الوادي للتطوير العقاري شركة شخص واحد"}, None, {})
    assert ctx["company"].display_name == "شركة كنوز الوادي للتطوير العقاري"
    assert ctx["company"].name == "شركة كنوز الوادي للتطوير العقاري شركة شخص واحد"


def test_validator_accepts_display_name_and_filter():
    assert render.validate_template("تحية لفريق {{ company.display_name }}") == []
    assert render.validate_template("تحية لفريق {{ company.name | display_name }}") == []


def test_render_uses_display_name():
    body = "تحية طيبة لفريق {{ company.display_name }}."
    ctx = render.build_context({"name": "واثق لتطوير العقاري"}, None, {})
    result = render.render_text(body, ctx, seed="s")
    assert result.ok
    assert result.text == "تحية طيبة لفريق واثق للتطوير العقاري."
