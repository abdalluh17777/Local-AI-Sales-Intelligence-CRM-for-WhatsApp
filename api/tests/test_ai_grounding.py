"""AI grounding: unsupported claims (retry once, then not offered), entity grounding in reply_triage,
honest proofread change lists, the ``ai.claim_words`` setting and ``interest_score`` on suggestions."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

from typing import Any

from app.ai.jobs.proofread import complete_changes
from app.ai.validation import DEFAULT_CLAIM_WORDS, ClaimChecker, Grounding, edit_ops, honorific_names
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

PRODUCT = [
    "معمار منصة لاستلام كل مرحلة بمحضر معتمد، ومتابعة كل ملاحظة حتى تُغلق.",
    "حسابات العملاء والمستأجرين والمقاولين مجانية دون حد.",
    "يُخصم ما سُدد من التجربة من قيمة السنة الأولى. وكل تجديد اثنا عشر شهرًا كاملة دون خصم.",
    "- شهادات أمنية (ISO وغيرها) أو اعتماد جهات: غير منشور.",
    "**لا تقل:** شهادات ISO أو غيرها.",
    "| الهيئة العامة للعقار | REGA | الجهة المنظمة للقطاع العقاري |",
    "قرار ضمان لكل طلب صيانة.",
]


# ---- validation units --------------------------------------------------------------------------------------
def test_claim_checker_needs_support_for_each_claim() -> None:
    cc = ClaimChecker(DEFAULT_CLAIM_WORDS, PRODUCT)
    assert cc.unsupported("لكل مرحلة محضر معتمد يُرجع إليه.") == []
    assert cc.unsupported("حسابات العملاء مجانية دون حد.") == []
    assert cc.unsupported("قرار ضمان لكل طلب.") == []
    assert cc.unsupported("التجربة المدفوعة تُخصم من قيمة السنة الأولى.") == []  # «تُخصم» is not «خصم»
    assert cc.unsupported("المحضر الإلكتروني معتمدة من الهيئة.") == ["المحضر الإلكتروني معتمدة من الهيئة"]
    assert cc.unsupported("نقدم لكم خصم 20% على السنة الأولى.")  # only «دون خصم» / «لا تذكر» in memory
    assert cc.unsupported("المنصة حاصلة على شهادة ISO 27001.")  # negated or «لا تقل» lines never support
    assert cc.unsupported("المنصة متوافق مع متطلبات وزارة الإسكان.")
    assert cc.unsupported("المنصة مسجل لدى وزارة التجارة.")
    assert cc.unsupported("عرض {{company.name}} بلا أي ادعاء.") == []


def test_claim_words_are_configurable() -> None:
    cc = ClaimChecker(["حصري"], PRODUCT)
    assert cc.unsupported("عرض حصري لكم.") and cc.unsupported("المحضر معتمد من الهيئة.") == []


def test_grounding_helpers() -> None:
    g = Grounding("[x] العميل: تواصلوا مع م. خالد مدير المشاريع 0551234567 أو k@baha.example", "سامي العتيبي")
    assert g.name("م. خالد") and g.name("خالد") and g.name("سامي العتيبي") and not g.name("أحمد")
    assert g.phone("+966551234567") and g.phone("055 123 4567") and not g.phone("0559999999")
    assert g.email("K@Baha.example") and not g.email("x@baha.example")
    assert honorific_names("أجاب م. خالد وذكر المهندس أحمد") == ["خالد", "أحمد"]


def test_edit_ops_and_complete_changes() -> None:
    real = edit_ops("السلام عليكم استاذ خالد\nحبيت اعرفك", "السلام عليكم الأستاذ خالد،\nأودّ أن أعرّفك")
    assert real == [
        {"from": "استاذ", "to": "الأستاذ"},
        {"from": "خالد", "to": "خالد،"},
        {"from": "حبيت", "to": "أودّ"},
        {"from": "اعرفك", "to": "أن أعرّفك"},
    ]
    model = [{"from": "حبيت", "to": "أودّ", "reason": "عامية → فصحى"}]
    changes, source = complete_changes(model, real)
    assert source == "computed" and len(changes) == 4
    assert changes[2]["reason"] == "عامية → فصحى" and changes[0]["reason"] == "تصحيح لغوي"
    assert complete_changes(model * 4, real) == (model * 4, "model")


# ---- jobs with the fake model ------------------------------------------------------------------------------
CLAIM_REPLY = "وعليكم السلام، نعم المحضر الإلكتروني معتمد من الهيئة ويمكن توقيعه."
CLEAN_REPLY = "وعليكم السلام، شكرًا لك. سنتواصل معه إن شاء الله."


def triage_answer(replies: list[str], **extra: Any) -> dict[str, Any]:
    return {
        "intent": "wants_details",
        "interest_score": 70,
        "entities": {
            "names": ["م. خالد", "أحمد"],
            "roles": ["مدير المشاريع"],
            "phones": ["0551234567", "0509999999"],
            "emails": ["ghost@nowhere.example"],
            "dates": [],
            "projects": [],
            "objections": [],
        },
        "summary": "أحالنا العميل إلى م. خالد، وذكر المهندس أحمد.",
        "suggested_replies": [{"label": f"رد {i}", "text": t} for i, t in enumerate(replies)],
        "suggested_updates": {
            "lifecycle_stage": "contacted",
            "deal_stage_hint": "",
            "next_followup_days": 2,
            "tasks": [],
            "new_contact": {"name": "أحمد", "role": "مدير", "phone": "0509999999", "email": ""},
            "opt_out": False,
        },
        "needs_attention": False,
        **extra,
    }


def _triage(ai_admin, fake: FakeOllama, answers: list[dict[str, Any]]) -> dict[str, Any]:  # noqa: ANN001
    calls = {"n": 0}

    def answer(body: dict[str, Any]) -> dict[str, Any]:
        calls["n"] += 1
        return answers[min(calls["n"], len(answers)) - 1]

    fake.overrides["reply_triage"] = answer
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    conv_id, _ = create_conversation(company["id"], contact["id"], REDIRECT_THREAD)
    r = ai_admin.post("/api/ai/triage", json={"conversation_id": conv_id})
    assert r.status_code == 200, r.text
    return r.json()


def test_triage_claim_is_retried_once_then_the_reply_is_dropped(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    body = _triage(ai_admin, fake, [triage_answer([CLAIM_REPLY, CLEAN_REPLY, CLEAN_REPLY])])
    assert len(fake.chats("reply_triage")) == 2  # one retry with the correction
    assert "approval, licence" in fake.chats("reply_triage")[-1]["messages"][-1]["content"]
    out = body["output"]
    first = out["suggested_replies"][0]
    assert "unsupported_claim" in first["flags"] and first["claims"]
    replies = [s for s in body["suggestions"] if s["kind"] == "reply"]
    # the customer's newest message («تواصلوا مع م. خالد…») is not a greeting: «وعليكم السلام» is stripped
    stripped = "شكرًا لك. سنتواصل معه إن شاء الله."
    assert len(replies) == 2 and all(s["payload"]["text"] == stripped for s in replies)


def test_triage_claim_fixed_on_retry(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    body = _triage(
        ai_admin,
        fake,
        [triage_answer([CLAIM_REPLY, CLEAN_REPLY, CLEAN_REPLY]), triage_answer([CLEAN_REPLY] * 3)],
    )
    assert len(fake.chats("reply_triage")) == 2
    assert "unsupported_claim" not in body["output"]["flags"]
    assert len([s for s in body["suggestions"] if s["kind"] == "reply"]) == 3


def test_triage_drops_ungrounded_entities_and_flags_the_summary(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    body = _triage(ai_admin, fake, [triage_answer([CLEAN_REPLY] * 3)])
    out = body["output"]
    assert out["entities"]["names"] == ["م. خالد"]
    assert out["entities"]["phones"] == ["0551234567"] and out["entities"]["emails"] == []
    assert "ungrounded_entity" in out["flags"]
    assert out["ungrounded"]["names"] == ["أحمد"] and "0509999999" in out["ungrounded"]["phones"]
    assert out["ungrounded"]["summary_names"] == ["أحمد"]
    # the invented contact lost its name and phone: nothing left to suggest
    assert out["suggested_updates"]["new_contact"] is None
    kinds = sorted(s["kind"] for s in body["suggestions"])
    assert "contact" not in kinds
    for s in body["suggestions"]:
        assert s["payload"]["interest_score"] == 70


def test_opening_draft_with_a_claim_is_not_offered(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    good = (
        "السلام عليكم،\nمعك عبدالله من فريق معمار.\nلاحظت أن لديكم مشروعات تحت الإنشاء.\n"
        "هل أنت الشخص المناسب للحديث عن الاستلام؟\nوإن لم يكن الموضوع مناسبًا يكفي الرد بكلمة توقف."
    )
    bad = good.replace("لاحظت أن", "منصتنا حاصلة على شهادة ISO، ولاحظت أن")
    drafts = [
        {"style": "مباشرة", "text": bad, "cited_field": "x", "cited_fact": "x"},
        {"style": "مبنية على المشروع", "text": good, "cited_field": "x", "cited_fact": "x"},
        {"style": "مبنية على مشكلة التسليمات", "text": good, "cited_field": "x", "cited_fact": "x"},
    ]
    fake.overrides["opening_drafts"] = {"drafts": drafts}
    body = ai_admin.post("/api/ai/opening-drafts", json={"company_id": company["id"]}).json()
    assert len(fake.chats("opening_drafts")) == 2
    flagged = [d for d in body["output"]["drafts"] if "unsupported_claim" in d["flags"]]
    assert len(flagged) == 1 and len(body["suggestions"]) == 2


def test_objection_answer_with_a_claim_gets_no_suggestion(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.overrides["objection_answer"] = {
        "answer": "نعم، المنصة مرخصة من الهيئة العامة للعقار.",
        "cited_facts": ["الجهة المنظمة للقطاع العقاري"],
        "needs_team": False,
    }
    body = ai_admin.post("/api/ai/objection", json={"question": "هل المنصة مرخصة من الهيئة؟"}).json()
    assert len(fake.chats("objection_answer")) == 2
    assert "unsupported_claim" in body["output"]["flags"] and body["suggestions"] == []


def test_claim_words_setting(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    current = ai_admin.get("/api/settings").json()
    ai_value = current.get("ai") if isinstance(current, dict) else None
    words = (ai_value or {}).get("claim_words") or list(DEFAULT_CLAIM_WORDS)
    assert "معتمد" in words
    r = ai_admin.put("/api/settings/ai", json={"value": {"claim_words": ["حصري", " حصري ", ""]}})
    assert r.status_code == 200, r.text
    assert r.json()["value"]["claim_words"] == ["حصري"]
    body = _triage(ai_admin, fake, [triage_answer([CLAIM_REPLY, CLEAN_REPLY, CLEAN_REPLY])])
    assert len(fake.chats("reply_triage")) == 1  # «معتمد» is no longer a claim word
    assert "unsupported_claim" not in body["output"]["flags"]


def test_proofread_change_list_is_completed_from_the_diff(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.overrides["proofread"] = {
        "corrected_text": "السلام عليكم الأستاذ خالد،\nأودّ أن أعرّفك على منصتنا.",
        "changes": [{"from": "حبيت", "to": "أودّ", "reason": "عامية → فصحى"}],
        "tone_flags": [],
        "structure_ok": True,
    }
    out = ai_admin.post(
        "/api/ai/proofread", json={"text": "السلام عليكم استاذ خالد\nحبيت اعرفك على منصتنا."}
    ).json()["output"]
    assert out["changes_source"] == "computed" and len(out["changes"]) == 4
    assert {"from": "حبيت", "to": "أودّ", "reason": "عامية → فصحى"} in out["changes"]
