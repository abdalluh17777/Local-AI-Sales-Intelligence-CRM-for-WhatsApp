"""template rendering engine (Jinja sandbox + spin), placeholders, links, validation."""

from __future__ import annotations

import pytest

from app.campaigns.render import (
    build_context,
    contains_link,
    extract_placeholders,
    extract_variables,
    first_name,
    honorific,
    render_text,
    resolve_spin,
    validate_template,
)

COMPANY = {
    "name": "شركة الأفق العقارية",
    "city": "الرياض",
    "type": "مطور",
    "audit_class": "A1",
    "fit_score": 87,
    "website": None,
    "research_json": {"المشروع/الحالة": "مجمع سكني تحت الإنشاء", "فارغ": ""},
}
CONTACT = {"full_name": "م. خالد العتيبي", "role": "مدير المشاريع"}
BRAND = {"company": "معمار", "sender_name": "عبدالله", "signature": ""}


def ctx(**kw):  # noqa: ANN003, ANN201
    return build_context(kw.get("company", COMPANY), kw.get("contact", CONTACT), BRAND, kw.get("ai_hook", ""))


def test_variables_render_with_whitelisted_context() -> None:
    body = (
        "السلام عليكم {{ contact.honorific }} {{ contact.first_name }}، معك {{ sender.sender_name }} من "
        "{{ sender.company }}. لاحظنا {{ research['المشروع/الحالة'] }} لدى {{ company.name }} "
        "في {{ company.city }}."
    )
    r = render_text(body, ctx(), "1:a")
    assert r.ok and r.missing_variables == []
    assert r.text == (
        "السلام عليكم المهندس خالد، معك عبدالله من معمار. لاحظنا مجمع سكني تحت الإنشاء لدى "
        "شركة الأفق العقارية في الرياض."
    )
    assert r.length == len(r.text) and r.has_link is False


def test_strict_undefined_reports_every_missing_variable_and_does_not_render() -> None:
    r = render_text(
        "{{ company.website }} {{ sender.signature }} {{ research['فارغ'] }} {{ contact.role }}", ctx(), 1
    )
    assert r.text is None and not r.ok
    assert r.missing_variables == ["company.website", "sender.signature", "research.فارغ"]


def test_missing_values_are_false_in_conditions() -> None:
    body = "مرحباً{% if company.website %} {{ company.website }}{% endif %}"
    body += "{% if ai_hook %} {{ ai_hook }}{% endif %}."
    assert render_text(body, ctx(), 1).text == "مرحباً."
    assert render_text(body, ctx(ai_hook="رأينا مشروعكم الجديد"), 1).text == "مرحباً رأينا مشروعكم الجديد."
    no_contact = render_text("{{ contact.first_name }}", ctx(contact=None), 1)
    assert no_contact.missing_variables == ["contact.first_name"]


def test_spin_is_deterministic_per_seed_and_varies_across_seeds() -> None:
    body = "{مرحباً|أهلاً|السلام عليكم} {{ contact.first_name }}، {نود|يسعدنا} التواصل."
    first = render_text(body, ctx(), "777:R1").text
    assert first == render_text(body, ctx(), "777:R1").text  # re-render is stable
    variants = {render_text(body, ctx(), f"777:R{i}").text for i in range(40)}
    assert len(variants) > 3
    assert all(v.split()[0] in ("مرحباً", "أهلاً", "السلام") for v in variants)


def test_spin_preserves_jinja_placeholders_byte_for_byte() -> None:
    body = "{أهلاً {{ contact.first_name }}|مرحباً {{  contact.first_name|first_name }}} {{ company.name }}"
    for seed in range(10):
        out = resolve_spin(body, __import__("random").Random(seed))
        assert "{{ company.name }}" in out
        assert "{{ contact.first_name }}" in out or "{{  contact.first_name|first_name }}" in out
    assert extract_placeholders(body) == [
        "{{ contact.first_name }}",
        "{{  contact.first_name|first_name }}",
        "{{ company.name }}",
    ]


def test_escapes_and_literal_braces() -> None:
    r = render_text(r"رمز \{خاص\} و {بدون_خيارات} و \| خط", ctx(), 1)
    assert r.text == "رمز {خاص} و {بدون_خيارات} و | خط"
    assert render_text("{{ '{{' }} قوسان", ctx(), 1).text == "{{ قوسان"


def test_filters_first_name_and_honorific() -> None:
    assert first_name("م. خالد العتيبي") == "خالد"
    assert first_name("عبد الله الشهري") == "عبد الله"
    assert first_name("الأستاذ  محمد") == "محمد"
    assert honorific("د. سارة") == "الدكتور" and honorific("فهد", "مهندس موقع") == "المهندس"
    assert honorific("محمد أحمد") == "الأستاذ"
    r = render_text("{{ contact.full_name | first_name }} / {{ 'م. سعد' | honorific }}", ctx(), 1)
    assert r.text == "خالد / المهندس"


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("زوروا memar.example للتفاصيل", True),
        ("https://memar.example/request", True),
        ("www.example.example", True),
        ("راسلنا wa.me/966500000000", True),
        ("بريدنا contact@memar.example", False),
        ("م. خالد، مدير المشاريع.", False),
        ("رقم 3.5 مليون", False),
    ],
)
def test_contains_link(text: str, expected: bool) -> None:
    assert contains_link(text) is expected


def test_extract_variables_includes_every_spin_option() -> None:
    body = (
        "{ {{ contact.first_name }}|{{ contact.honorific }} } {% if research['المشروع/الحالة'] %}x{% endif %}"
    )
    assert extract_variables(body) == ["contact.first_name", "contact.honorific", "research.المشروع/الحالة"]


def test_validate_template_reports_errors() -> None:
    codes = {
        e["code"] for e in validate_template("{{ foo }} {{ company.region }} {{ company._x }} {a|{b|c}}")
    }
    assert codes == {"unknown_variable", "unknown_field", "unsafe_attribute", "spin_nested"}
    assert validate_template("{% if %}")[0]["code"] == "syntax_error"
    assert validate_template("{{ company.name | nosuch }}")[0]["code"] == "syntax_error"
    assert validate_template("{مرحبا|أهلا")[0]["code"] == "spin_unclosed"
    assert validate_template("  ")[0]["code"] == "empty_body"
    assert validate_template("{مرحبا|أهلا} {{ contact.first_name }} {{ ai_hook }}") == []


def test_sandbox_blocks_unsafe_access() -> None:
    r = render_text("{{ company.__class__.__mro__ }}", ctx(), 1)
    assert r.text is None
    r = render_text("{{ ''.__class__.__mro__[1].__subclasses__() }}", ctx(), 1)
    assert r.text is None and r.errors
