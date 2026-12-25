"""the memory bundler (order, per-job inclusion rules, priorities, budget, company/contact/thread)."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

from collections.abc import Iterator

import pytest
from sqlalchemy.orm import Session

from app.ai.bundler import build_bundle, company_fields, keyword_tags, split_sections
from app.db.session import SessionLocal
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.whatsapp import Conversation
from tests.fixtures.fake_ollama import (  # noqa: F401
    REDIRECT_THREAD,
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_settings,
    create_company,
    create_contact,
    create_conversation,
    fake,
    fake_ollama_server,
)

BIG = 30000


@pytest.fixture
def db(ai_admin) -> Iterator[Session]:  # noqa: ANN001
    s = SessionLocal()
    yield s
    s.close()


def keys(bundle, group: str | None = None) -> set[str]:  # noqa: ANN001
    return {m.get("key") for m in bundle.manifest if group is None or m["group"] == group}


def sections(bundle, key: str) -> set[str]:  # noqa: ANN001
    return {m.get("section") for m in bundle.manifest if m.get("key") == key}


def test_split_sections_and_tag_comments() -> None:
    body = (
        "# عنوان\nمقدمة\n\n## أول\n<!-- tags: ejar, integrations -->\nنص\n\n"
        "```\n## ليس عنوانًا\n```\n## ثان\nنص"
    )
    secs = split_sections(body)
    assert [s.heading for s in secs] == ["", "أول", "ثان"]
    assert secs[1].tags == {"ejar", "integrations"} and "tags:" not in secs[1].text
    assert "## ليس عنوانًا" in secs[1].text
    assert {"ejar", "integrations"} <= keyword_tags("هل تربطون بمنصة إيجار؟")
    assert "pricing" in keyword_tags("كم السعر؟") and "call" in keyword_tags("متى المكالمة")


def test_order_and_style_first(db: Session) -> None:
    company = db.query(Company).first() or None
    b = build_bundle(db, "reply_triage", company=company)
    groups = [m["group"] for m in b.manifest]
    order = ["style", "knowledge", "company", "contact", "sent", "messages"]
    assert groups == sorted(groups, key=order.index)
    assert b.text.index("=== الأسلوب والممنوعات ===") < b.text.index("=== حقائق المنتج")


@pytest.mark.parametrize("job", ["opening_drafts", "reply_triage", "objection_answer", "template_variants"])
def test_budget_is_respected_and_forbidden_list_kept(ai_admin, db: Session, job: str) -> None:  # noqa: ANN001
    company = db.get(Company, create_company(ai_admin)["id"])
    full = build_bundle(db, job, company=company, question="كم السعر؟", budget_tokens=BIG)
    small = build_bundle(db, job, company=company, question="كم السعر؟", budget_tokens=3000)
    assert full.tokens > small.tokens and small.tokens <= 3000 + 50
    assert small.dropped and all(not d.get("protected") for d in small.dropped)
    forbidden = {m["section"] for m in full.manifest if m.get("key") == "style/forbidden.md"}
    assert forbidden and forbidden == sections(small, "style/forbidden.md")
    # dropped first: the lowest rank
    kept_min = (
        min(m["rank"] for m in small.manifest if not m["protected"])
        if any(not m["protected"] for m in small.manifest)
        else 999
    )
    assert max(d["rank"] for d in small.dropped) <= kept_min + 40


def test_examples_only_for_opening_jobs(ai_admin, db: Session) -> None:  # noqa: ANN001
    company = db.get(Company, create_company(ai_admin)["id"])
    for job in ("opening_drafts", "template_variants", "hook_sentence"):
        assert "style/examples.md" in keys(build_bundle(db, job, company=company, budget_tokens=BIG)), job
    for job in ("reply_triage", "objection_answer", "proofread", "thread_summary"):
        assert "style/examples.md" not in keys(build_bundle(db, job, company=company, budget_tokens=BIG)), job


def test_call_script_only_for_calls(ai_admin, db: Session) -> None:  # noqa: ANN001
    script = "playbooks/call-script.md"
    assert script in keys(build_bundle(db, "call_note_structure", question="مكالمة", budget_tokens=BIG))
    assert script in keys(
        build_bundle(db, "objection_answer", question="ماذا أقول في المكالمة الأولى؟", budget_tokens=BIG)
    )
    assert script not in keys(
        build_bundle(db, "objection_answer", question="هل تربطون بمنصة إيجار؟", budget_tokens=BIG)
    )
    assert script not in keys(build_bundle(db, "reply_triage", budget_tokens=BIG))
    assert script not in keys(build_bundle(db, "opening_drafts", budget_tokens=BIG))


@pytest.mark.parametrize("job", ["reply_triage", "objection_answer", "opening_drafts"])
def test_pricing_always_kept_for_price_sensitive_jobs(ai_admin, db: Session, job: str) -> None:  # noqa: ANN001
    company = db.get(Company, create_company(ai_admin)["id"])
    b = build_bundle(db, job, company=company, question="هل يوجد تطبيق جوال؟", budget_tokens=1500)
    pricing = [m for m in b.manifest if m.get("key") == "product/20-plans-and-pricing.md"]
    assert pricing and all(m["protected"] for m in pricing)
    assert "1,250 ر.س" in b.text and "33,000 ر.س" in b.text
    assert "product/20-plans-and-pricing.md" not in keys(build_bundle(db, "proofread", budget_tokens=BIG))


def test_priority_rules(ai_admin, db: Session) -> None:  # noqa: ANN001
    company = db.get(Company, create_company(ai_admin)["id"])
    # priority 4 (glossary) only on an explicit match
    assert "product/50-glossary.md" not in keys(
        build_bundle(db, "opening_drafts", company=company, budget_tokens=BIG)
    )
    assert "product/50-glossary.md" in keys(
        build_bundle(db, "objection_answer", question="ما معنى مصطلح الوحدة النشطة؟", budget_tokens=BIG)
    )
    # priority 2 sections only when their tags match the job or the question
    b = build_bundle(db, "objection_answer", question="هل تربطون بمنصة إيجار؟", budget_tokens=BIG)
    faq = sections(b, "faq/faq.md")
    assert "الربط مع الأنظمة الأخرى" in faq and "الاستخدام في الموقع" not in faq
    assert "8. الربط مع إيجار" in sections(b, "objections/objections.md")
    assert "2. «ماشيين على Excel وقروبات الواتساب»" not in sections(b, "objections/objections.md")
    # priority 1 always (for jobs that read product memory), even without any match
    assert "product/30-boundaries-and-honest-answers.md" in keys(b)
    assert "product/00-overview.md" in keys(build_bundle(db, "reply_triage", budget_tokens=BIG))
    # proofreading reads the style memory only
    assert keys(build_bundle(db, "proofread", budget_tokens=BIG)) <= {
        "style/forbidden.md",
        "style/tone-and-register.md",
        "style/message-skeletons.md",
    }


def test_company_contact_sent_and_messages(ai_admin, db: Session) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    ai_admin.post(
        f"/api/companies/{company['id']}/memory",
        json={"title": "ملاحظة", "body_md": "لديهم مقاولان رئيسيان في باحة 9."},
    )
    thread = [("outbound", f"رسالة رقم {i}") for i in range(8)] + REDIRECT_THREAD
    conv_id, _ = create_conversation(company["id"], contact["id"], thread)
    from app.db.session import write_session
    from app.models.campaigns import Campaign
    from app.models.whatsapp import Message

    with write_session() as s:
        campaign = Campaign(name="حملة أكتوبر")
        s.add(campaign)
        s.flush()
        first = (
            s.query(Message).filter(Message.conversation_id == conv_id).order_by(Message.occurred_at).first()
        )
        first.campaign_id = campaign.id
        first.body = "رسالة الحملة الأولى عن الاستلام"
    conv = db.get(Conversation, conv_id)
    b = build_bundle(
        db,
        "reply_triage",
        company=db.get(Company, company["id"]),
        contact=db.get(Contact, contact["id"]),
        conversation=conv,
        budget_tokens=BIG,
    )
    assert "- المشروع/الحالة المختصرة: باحة 1–12" in b.text
    assert "- المخاطر/النواقص (داخلي: لا يُذكر للعميل):" in b.text
    assert "مقاولان رئيسيان" in b.text and "- الاسم: سامي العتيبي" in b.text
    assert "- المخاطبة المقترحة: المهندس" in b.text
    assert "=== ما أُرسل سابقًا لهذه الجهة ===" in b.text and "رسالة الحملة الأولى عن الاستلام" in b.text
    lines = b.messages_text.splitlines()
    assert len(lines) == 10 and lines[-1].endswith("تواصلوا مع م. خالد مدير المشاريع 0551234567")
    assert "سامي العتيبي: وعليكم السلام" in b.messages_text and "] نحن: رسالة رقم 7" in b.messages_text
    assert "=== آخر الرسائل" not in b.text  # triage puts the thread in the user prompt
    assert b.company_fields["المدينة"] == "الرياض"
    assert "0551234567" in b.evidence.numbers
    opening = build_bundle(
        db, "opening_drafts", company=db.get(Company, company["id"]), conversation=conv, budget_tokens=BIG
    )
    assert "=== آخر الرسائل (الأحدث في الأسفل) ===" in opening.text


def test_research_aliases_and_nested_sheets(ai_admin, db: Session) -> None:  # noqa: ANN001
    company = Company(
        name="شركة تجربة",
        name_normalized="شركه تجربه",
        lifecycle_stage="lead",
        research_json={
            "الحملة_الأولى": {
                "المشروع/الحالة": "برج سكني تحت الإنشاء",
                "المخاطر قبل التواصل": "تأكيد المشروع",
            },
            "المدينة/المنطقة": "جدة",
        },
    )
    fields = {label: (value, internal) for label, value, internal in company_fields(company)}
    assert fields["المشروع/الحالة المختصرة"] == ("برج سكني تحت الإنشاء", False)
    assert fields["المخاطر/النواقص"] == ("تأكيد المشروع", True)
    assert fields["المدينة"] == ("جدة", False)
