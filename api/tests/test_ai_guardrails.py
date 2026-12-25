"""Internal research values never reach customer-facing prompts and are caught
when echoed; the whole request stays under its token cap, oldest thread lines first;
``ApplyIn`` bounds; proofreading turns dialect into MSA."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai import hooks
from app.ai.bundler import build_bundle
from app.ai.jobs.base import load_prompt
from app.ai.jobs.runner import MODEL_NUM_CTX, REQUEST_TOKEN_CAP, fit_request
from app.ai.validation import dialect_hits, internal_leaks
from app.core.time import now_utc
from app.db.session import SessionLocal, write_session
from app.models.ai import AiJob, AiSuggestion
from app.models.companies import Company
from app.models.timeline import Task
from app.models.whatsapp import Conversation
from tests.fixtures.fake_ollama import (  # noqa: F401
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

RISK = "عدد فريق الموقع غير معروف، وصاحب قرار الاستلام غير مؤكد."
LEAKING_HOOK = "لاحظت أن عدد فريق الموقع لديكم غير معروف، وصاحب قرار الاستلام غير مؤكد"


@pytest.fixture
def db(ai_admin) -> Iterator[Session]:  # noqa: ANN001
    s = SessionLocal()
    yield s
    s.close()


@pytest.mark.parametrize("job", ["opening_drafts", "hook_sentence", "objection_answer"])
def test_customer_facing_jobs_never_see_internal_lines(ai_admin, db: Session, job: str) -> None:  # noqa: ANN001
    company = db.get(Company, create_company(ai_admin)["id"])
    b = build_bundle(db, job, company=company, question="ما المنصة؟", budget_tokens=30000)
    assert "(داخلي: لا يُذكر للعميل)" not in b.text and RISK not in b.text
    assert "مكالمة تعريفية قصيرة" not in b.text and "أولوية عالية: مشاريع" not in b.text
    assert "المخاطر/النواقص" not in b.company_fields and "المشروع/الحالة المختصرة" in b.company_fields
    assert b.internal_tokens  # the post-check still knows them
    assert internal_leaks(LEAKING_HOOK, b.internal_tokens)
    assert not internal_leaks("لاحظت أن مشروعكم باحة 8–11 تحت الإنشاء", b.internal_tokens)


def test_triage_keeps_internal_lines_for_its_analysis(ai_admin, db: Session) -> None:  # noqa: ANN001
    company = db.get(Company, create_company(ai_admin)["id"])
    b = build_bundle(db, "reply_triage", company=company, budget_tokens=30000)
    assert "- المخاطر/النواقص (داخلي: لا يُذكر للعميل): " + RISK in b.text
    assert b.internal_tokens  # its suggested replies are customer-facing and checked
    summary = build_bundle(db, "thread_summary", company=company, budget_tokens=30000)
    assert RISK in summary.text and not summary.internal_tokens  # internal use: no leak check


def test_a_hook_that_echoes_an_internal_value_is_not_used(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.overrides["hook_sentence"] = {"sentence": LEAKING_HOOK, "cited_field": "المشروع/الحالة المختصرة"}
    company_id = create_company(ai_admin)["id"]
    s = SessionLocal()
    try:
        company = s.get(Company, company_id)
        assert ai_admin.portal.call(hooks.write_hook_sentence, s, company, None, {}) is None
        ai_admin.portal.call(hooks.drain)
    finally:
        s.close()
    with SessionLocal() as s:
        job = s.scalar(select(AiJob).where(AiJob.kind == "hook_sentence"))
        assert "internal_leak" in job.output_json["flags"]


def test_opening_drafts_that_leak_are_retried_then_not_offered(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    leaking = {
        "drafts": [
            {
                "style": style,
                "text": "السلام عليكم، معك عبدالله من فريق معمار. "
                + LEAKING_HOOK
                + " وإن لم يكن الموضوع مناسبًا "
                "يكفي الرد بكلمة توقف.",
                "cited_field": "المشروع/الحالة المختصرة",
                "cited_fact": "باحة 1–12",
            }
            for style in ("مباشرة", "مبنية على المشروع", "مبنية على مشكلة التسليمات")
        ]
    }
    fake.overrides["opening_drafts"] = leaking
    r = ai_admin.post("/api/ai/opening-drafts", json={"company_id": company["id"]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(fake.chats("opening_drafts")) == 2  # one retry with the «داخلي» correction
    assert "internal_leak" in body["flags"] and body["suggestions"] == []
    retry = fake.chats("opening_drafts")[-1]["messages"][-1]["content"]
    assert "«داخلي»" in retry


def test_a_long_thread_is_trimmed_to_the_request_cap(ai_admin, db: Session, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    thread = [("inbound" if i % 2 else "outbound", f"رسالة {i} " + "نص طويل جدا " * 140) for i in range(30)]
    conv_id, _ = create_conversation(company["id"], contact["id"], thread)
    from app.ai.jobs import get_spec

    spec = get_spec("thread_summary")
    prep = spec.prepare(db, {"conversation_id": conv_id}, None)
    lines_before = len(prep.bundle.message_lines)
    messages, info = fit_request(spec, prep, cap=4000)
    assert info["trimmed_messages"] > 0 and info["tokens_est"] <= 4000 and not info["over_cap"]
    assert len(prep.bundle.message_lines) == lines_before - info["trimmed_messages"]
    user = messages[-1]["content"]
    assert prep.bundle.message_lines[-1] in user  # the newest messages stay
    assert "رسالة 0 " not in user  # the oldest went first
    # the real job records the estimate next to Ollama's own count of the request
    r = ai_admin.post("/api/ai/thread-summary", json={"conversation_id": conv_id})
    assert r.status_code == 200, r.text
    with SessionLocal() as s:
        job = s.scalar(select(AiJob).where(AiJob.kind == "thread_summary"))
        request = job.input_ref_json["request"]
        assert request["cap"] == REQUEST_TOKEN_CAP and request["tokens_est"] <= REQUEST_TOKEN_CAP
        assert request["prompt_eval_count"] > 0 and "estimate_ratio" in request
        assert MODEL_NUM_CTX == 16384


def test_followup_days_are_bounded(ai_admin) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    conv_id, _ = create_conversation(company["id"], None, [("inbound", "ليس الآن")])
    with write_session() as s:
        sug = AiSuggestion(
            kind="update",
            conversation_id=conv_id,
            company_id=company["id"],
            payload_json={"next_followup_days": 10**9, "intent": "not_now"},
            decision="pending",
        )
        s.add(sug)
        s.flush()
        sug_id = sug.id
    r = ai_admin.post(f"/api/ai/suggestions/{sug_id}/accept", json={"apply": {"next_followup_days": 10**9}})
    assert r.status_code == 422
    r = ai_admin.post(f"/api/ai/suggestions/{sug_id}/accept", json={})  # the stored value is clamped too
    assert r.status_code == 200, r.text
    with SessionLocal() as s:
        task = s.scalar(select(Task))
        assert task.due_at <= now_utc() + timedelta(days=366)
        assert s.get(Conversation, conv_id) is not None


# ---- proofreading register ------------------------------------------------------------
def test_prompts_ask_for_msa_and_were_bumped() -> None:
    load_prompt.cache_clear()
    system, proofread = load_prompt("_system"), load_prompt("proofread")
    assert system.version == "3"  # claims, complete change lists
    # proofread v4 (live test, October 2026): plural courtesy formulas stay plural; names are data
    assert proofread.version == "4"
    for word in ("حبيت", "ابغى", "وش"):
        assert word in system.text and word in proofread.text
    assert "حياك الله" in proofread.text and "placeholder" in proofread.text.lower()
    assert "يعطيكم العافية" in proofread.text and "never change it to the singular" in proofread.text
    assert "Names are data" in proofread.text


def test_dialect_left_by_the_proofreader_is_retried_then_flagged(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    assert dialect_hits("حبيت أعرفك على منصتنا اللي تساعد {{company.name}}") == ["حبيت", "اللي"]
    assert dialect_hits("أودّ أن أعرّفك على منصتنا التي تساعد {{company.name}}") == []
    calls = {"n": 0}

    def answer(body: dict) -> dict:
        calls["n"] += 1
        text = "حياك الله، حبيت أعرفك على منصتنا اللي تساعد {{company.name}}."
        if calls["n"] > 1:
            text = "حياك الله، أودّ أن أعرّفك على منصتنا التي تساعد {{company.name}}."
        return {"corrected_text": text, "changes": [], "tone_flags": [], "structure_ok": True}

    fake.overrides["proofread"] = answer
    r = ai_admin.post(
        "/api/ai/proofread", json={"text": "حياك الله، حبيت اعرفك على منصتنا اللي تساعد {{company.name}}."}
    )
    assert r.status_code == 200, r.text
    out = r.json()["output"]
    assert (
        calls["n"] == 2
        and "حبيت" not in out["corrected_text"]
        and "{{company.name}}" in out["corrected_text"]
    )
    assert not [f for f in out["flags"] if f.startswith("dialect:")]
    fake.overrides["proofread"] = {
        "corrected_text": "وش رأيك في {{company.name}}؟",
        "changes": [],
        "tone_flags": [],
        "structure_ok": True,
    }
    out = ai_admin.post("/api/ai/proofread", json={"text": "وش رأيك في {{company.name}}؟"}).json()["output"]
    assert "dialect:وش" in out["flags"]
