"""Deterministic rules over the reply_triage answer.

Measured before the fix (27 realistic Saudi replies): suggested tasks dropped in 23 runs (the schema required
keys inside array items that Ollama's grammar never enforces), «opportunity» suggested for a bare «مرحبا»,
needs_attention true in 22 runs, every reply opened with «وعليكم السلام» (the model took OUR opening's
greeting for the customer's), the sender introduced as part of the customer's company, a competitor named
and compared, three identical closings for an opt-out, and interest_score 85 for almost everything. The model
classifies; ``app.ai.jobs.reply_triage`` tables and post-processors now decide what the operator sees.
"""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

from typing import Any

import pytest

from app.ai.jobs.base import Prepared, finish_prep, text_flags
from app.ai.jobs.reply_triage import (
    allowed_stage,
    capped_score,
    customer_greeted,
    strip_misplaced_greeting,
    task_items,
)
from app.ai.validation import competitor_hits
from tests.fixtures.fake_ollama import (  # noqa: F401
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_settings,
    create_company,
    create_conversation,
    fake,
    fake_ollama_server,
)

OPENING = "السلام عليكم ورحمة الله وبركاته، معكم عبدالله من منصة «معمار». هل أنتم الجهة المناسبة؟"


# ---- unit rules -------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("text", "greets"),
    [
        ("السلام عليكم، ممكن تفاصيل", True),
        ("سلام عليكم", True),
        ("وعليكم السلام، مين معي؟", False),  # answering our greeting is not a greeting
        ("مرحبا", False),
        ("توقف", False),
        ("", False),
        (None, False),
    ],
)
def test_customer_greeted(text: str | None, greets: bool) -> None:
    assert customer_greeted(text) is greets


@pytest.mark.parametrize(
    ("text", "greeted", "expected"),
    [
        ("وعليكم السلام ورحمة الله وبركاته، حياك الله. نقدم عرضًا.", False, "حياك الله. نقدم عرضًا."),
        ("وعليكم السلام، نعتذر عن الإزعاج.", False, "نعتذر عن الإزعاج."),
        ("عليكم السلام. شكرًا لك.", False, "شكرًا لك."),
        ("وعليكم السلام، شكرًا لك.", True, "وعليكم السلام، شكرًا لك."),  # the customer greeted: keep it
        ("وعليكم السلام، شكرًا لك.", None, "وعليكم السلام، شكرًا لك."),  # unknown (unit tests): keep it
        ("شكرًا لك، حياك الله.", False, "شكرًا لك، حياك الله."),
        ("وعليكم السلام", False, "وعليكم السلام"),  # nothing would remain: keep the text
    ],
)
def test_strip_misplaced_greeting(text: str, greeted: bool | None, expected: str) -> None:
    assert strip_misplaced_greeting(text, greeted) == expected


@pytest.mark.parametrize(
    ("intent", "stage", "expected"),
    [
        ("other", "opportunity", None),  # a bare greeting never becomes an opportunity
        ("interested", "opportunity", None),
        ("wants_price", "opportunity", "opportunity"),
        ("wants_demo", "qualified", "qualified"),
        ("not_now", "opportunity", None),
        ("not_now", "lost", None),
        ("not_interested", "lost", "lost"),
        ("opt_out", "lost", "lost"),
        ("opt_out", "opportunity", None),
        ("redirect_to", "qualified", None),
        ("question", "none", None),
        ("wants_price", "nonsense", None),
    ],
)
def test_allowed_stage(intent: str, stage: str, expected: str | None) -> None:
    assert allowed_stage(intent, stage) == expected


@pytest.mark.parametrize(
    ("intent", "score", "expected"),
    [
        ("interested", 85, 75),
        ("other", 85, 60),
        ("not_now", 85, 40),
        ("opt_out", 50, 5),
        ("wants_price", 85, 85),
        ("wants_demo", 140, 100),
        ("question", "x", 0),
        ("question", True, 0),
    ],
)
def test_capped_score(intent: str, score: Any, expected: int) -> None:
    assert capped_score(intent, score) == expected


def test_task_items_accept_strings_and_legacy_objects() -> None:
    raw = ["الاتصال بالمهندس فهد", {"title": "إرسال العرض", "due_in_days": 7}, {"due_in_days": 120}, "", 5]
    assert task_items(raw, 2) == [
        {"title": "الاتصال بالمهندس فهد", "due_in_days": 2},
        {"title": "إرسال العرض", "due_in_days": 7},
    ]
    assert task_items(None, 3) == []


def test_competitor_name_is_a_hard_forbidden_flag() -> None:
    assert competitor_hits("الفرق بيننا وبين تنافسكو أننا…") == ["تنافسكو"]
    assert competitor_hits("نستخدم Rivalsoft حاليًا") == ["rivalsoft"]
    assert competitor_hits("التنافس بين الأقسام مهم") == []  # whole words only
    prep = finish_prep(Prepared("reply_triage", "", refs={}))
    flags = text_flags("الفرق بيننا وبين تنافسكو أننا…", prep, check_numbers=False)
    assert "forbidden:تنافسكو" in flags


def test_a_lead_named_like_a_competitor_is_not_rejected() -> None:
    """Two leads may be called «شركة تنافسكو الحديثة للتطوير العقاري» and «شركة رايفل للتطوير…»: a reply
    that names the customer's own company is not a competitor mention."""

    assert (
        competitor_hits("تحية لفريق شركة رايفل للتطوير", allow="شركة رايفل للتطوير والاستثمار العقاري") == []
    )
    assert competitor_hits("نختلف عن تنافسكو", allow="شركة رايفل للتطوير") == ["تنافسكو"]
    prep = finish_prep(
        Prepared("reply_triage", "", refs={}, ctx={"known_names": ["شركة تنافسكو الحديثة للتطوير العقاري"]})
    )
    flags = text_flags("يسعدنا خدمة فريق شركة تنافسكو الحديثة.", prep, check_numbers=False)
    assert not any(f.startswith("forbidden:") for f in flags)


# ---- end to end through the job ----------------------------------------------------------------------------
def _post(client: Any, path: str, body: dict[str, Any]) -> dict[str, Any]:
    r = client.post(path, json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _answer(**over: Any) -> dict[str, Any]:
    base = {
        "intent": "interested",
        "interest_score": 85,
        "entities": {
            k: [] for k in ("names", "roles", "phones", "emails", "dates", "projects", "objections")
        },
        "summary": "رد العميل على رسالتنا.",
        "suggested_replies": [
            {
                "label": "تعريف",
                "text": "وعليكم السلام ورحمة الله وبركاته، حياك الله. معك عبدالله من معمار.",
            },
            {"label": "سؤال", "text": "وعليكم السلام، هل أنت المسؤول عن التسليم؟"},
            {"label": "عرض", "text": "وعليكم السلام، نقدم عرضًا توضيحيًا."},
        ],
        "suggested_updates": {
            "lifecycle_stage": "opportunity",
            "deal_stage_hint": "",
            "next_followup_days": 2,
            "tasks": ["الاتصال بالعميل غدًا"],
            "new_contact": {"name": "", "role": "", "phone": "", "email": ""},
            "opt_out": False,
        },
        "needs_attention": True,
    }
    base.update(over)
    return base


def test_greeting_thread_is_not_an_opportunity_and_keeps_the_tasks(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.overrides["reply_triage"] = _answer()
    company = create_company(ai_admin)
    conv_id, _ = create_conversation(company["id"], None, [("outbound", OPENING), ("inbound", "مرحبا")])
    out = _post(ai_admin, "/api/ai/triage", {"conversation_id": conv_id})["output"]
    # the prompt tells the model who it is and which message is newest
    user = fake.chats("reply_triage")[-1]["messages"][-1]["content"]
    assert "SENDER (you, writing the replies):" in user and "من منصة «معمار»" in user
    assert "NEWEST CUSTOMER MESSAGE: مرحبا" in user and "LANGUAGE OF THE CUSTOMER: Arabic" in user
    # deterministic rules over the answer
    assert [r["text"] for r in out["suggested_replies"]] == [
        "حياك الله. معك عبدالله من معمار.",
        "هل أنت المسؤول عن التسليم؟",
        "نقدم عرضًا توضيحيًا.",
    ]
    upd = out["suggested_updates"]
    assert upd["lifecycle_stage"] is None
    assert upd["tasks"] == [{"title": "الاتصال بالعميل غدًا", "due_in_days": 2}]
    assert out["needs_attention"] is False and out["interest_score"] == 75


def test_customer_greeting_keeps_the_reply_greeting(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.overrides["reply_triage"] = _answer(intent="wants_details")
    company = create_company(ai_admin)
    conv_id, _ = create_conversation(
        company["id"], None, [("outbound", OPENING), ("inbound", "السلام عليكم، ممكن تفاصيل أكثر")]
    )
    out = _post(ai_admin, "/api/ai/triage", {"conversation_id": conv_id})["output"]
    assert out["suggested_replies"][0]["text"].startswith("وعليكم السلام ورحمة الله وبركاته")
    assert out["suggested_updates"]["lifecycle_stage"] is None  # wants_details may not suggest «opportunity»


def test_opt_out_gets_one_closing_and_attention(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    conv_id, _ = create_conversation(company["id"], None, [("outbound", OPENING), ("inbound", "توقف")])
    body = _post(ai_admin, "/api/ai/triage", {"conversation_id": conv_id})
    out = body["output"]
    assert out["intent"] == "opt_out" and len(out["suggested_replies"]) == 1
    assert out["needs_attention"] is True and out["suggested_updates"]["opt_out"] is True
    assert out["suggested_updates"]["lifecycle_stage"] == "lost" and out["interest_score"] <= 5
    assert [s["kind"] for s in body["suggestions"]] == ["reply", "update"]


def test_competitor_reply_is_never_offered(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    replies = [
        {"label": "مقارنة", "text": "الفرق أن تنافسكو منصة عامة ونحن منصة مستقلة."},
        {"label": "عن معمار", "text": "معمار تنظم التسليم والملاحظات في مكان واحد."},
    ]
    fake.overrides["reply_triage"] = _answer(
        intent="question", suggested_replies=replies, needs_attention=False
    )
    company = create_company(ai_admin)
    conv_id, _ = create_conversation(
        company["id"], None, [("outbound", OPENING), ("inbound", "وش الفرق بينكم وبين تنافسكو؟")]
    )
    body = _post(ai_admin, "/api/ai/triage", {"conversation_id": conv_id})
    out = body["output"]
    assert out["rejected_by_policy"] == [{"index": 0, "label": "مقارنة", "flags": ["forbidden:تنافسكو"]}]
    offered = [s["payload"]["text"] for s in body["suggestions"] if s["kind"] == "reply"]
    assert offered == ["معمار تنظم التسليم والملاحظات في مكان واحد."]


def test_language_follows_the_newest_customer_message(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.overrides["reply_triage"] = _answer(
        intent="wants_details",
        suggested_replies=[{"label": "Details", "text": "Sure, here is a short overview of the platform."}],
    )
    company = create_company(ai_admin)
    conv_id, _ = create_conversation(
        company["id"], None, [("outbound", OPENING), ("inbound", "Hi, can you send more details?")]
    )
    out = _post(ai_admin, "/api/ai/triage", {"conversation_id": conv_id})["output"]
    user = fake.chats("reply_triage")[-1]["messages"][-1]["content"]
    assert "LANGUAGE OF THE CUSTOMER: English" in user
    assert out["language"] == "en" and out["suggested_replies"][0]["flags"] == []
