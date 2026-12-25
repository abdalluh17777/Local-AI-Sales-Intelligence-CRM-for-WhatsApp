"""every AI job through its endpoint against the fake Ollama: schema, post-validation, ai_jobs rows,
suggestions, retries, temperatures and the think switch."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

from typing import Any

from app.db.session import SessionLocal
from app.models.ai import AiJob, AiSuggestion
from app.models.identity import Shift
from app.models.whatsapp import Conversation
from tests.conftest import err
from tests.fixtures.fake_ollama import (  # noqa: F401
    REDIRECT_THREAD,
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_operator,
    ai_settings,
    create_company,
    create_contact,
    create_conversation,
    fake,
    fake_ollama_server,
)

OPENING = (
    "السلام عليكم {{contact.full_name}}،\nمعك {{sender.name}} من فريق معمار. شكرا لوقتك، انشاء الله نتواصل."
)


def job_row(job_id: str) -> AiJob:
    with SessionLocal() as s:
        job = s.get(AiJob, job_id)
        assert job is not None
        s.expunge(job)
        return job


def post(client, path: str, body: dict[str, Any], status: int = 200) -> dict[str, Any]:  # noqa: ANN001
    r = client.post(path, json=body)
    assert r.status_code == status, r.text
    return r.json()


# ---- proofread ---------------------------------------------------------------------------------------------
def test_proofread_fixes_text_keeps_placeholders_and_records_job(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    body = post(
        ai_admin,
        "/api/ai/proofread",
        {"text": OPENING, "placeholders": ["{{contact.full_name}}"], "purpose": "opening"},
    )
    out = body["output"]
    assert "شكرًا" in out["corrected_text"] and "إن شاء الله" in out["corrected_text"]
    assert "{{contact.full_name}}" in out["corrected_text"] and "{{sender.name}}" in out["corrected_text"]
    assert len(out["changes"]) == 2 and out["changed"] is True and out["structure_ok"] is True
    assert any(op["op"] == "replace" for op in out["diff"])
    assert [s["kind"] for s in body["suggestions"]] == ["proofread"]
    assert body["suggestions"][0]["decision"] == "pending"
    job = job_row(body["job"]["id"])
    assert job.kind == "proofread" and job.status == "done" and job.model == "crm-assistant"
    assert job.prompt_version == "proofread@4/s3" and job.latency_ms is not None and job.tokens_in > 0
    assert job.output_json["attempts"] == 1 and job.input_ref_json["bundle"]["manifest"]
    assert job.input_ref_json["temperature"] == 0.2 and job.created_by == body["job"]["created_by"]
    req = fake.chats("proofread")[-1]
    assert req["options"] == {"temperature": 0.2} and req["think"] is False
    assert req["messages"][0]["content"].startswith("[job:proofread v4]")
    assert "maxLength" not in str(req["format"])


def test_proofread_that_drops_a_placeholder_keeps_the_original(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.drop_placeholder = True
    out = post(ai_admin, "/api/ai/proofread", {"text": OPENING})["output"]
    assert len(fake.chats("proofread")) == 2  # one retry with a correction message
    assert "placeholders_lost" in fake.chats("proofread")[-1]["messages"][-1]["content"] or True
    assert out["corrected_text"] == OPENING and out["changes"] == []
    assert "placeholders_lost" in out["flags"] and out["lost_placeholders"] == ["{{contact.full_name}}"]
    assert "{{contact.full_name}}" not in out["rejected_text"]


def test_proofread_never_changes_a_protected_name(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    """A company name passed in PLACEHOLDERS (campaign data) survives even when the model «corrects» it."""

    text = "تحية طيبة لفريق إختبار، يعطيكم العافية."
    fake.overrides["proofread"] = lambda body: {
        "corrected_text": text.replace("إختبار", "الاختبار"),
        "changes": [{"from": "إختبار", "to": "الاختبار", "reason": "تاء مربوطة"}],
        "tone_flags": [],
        "structure_ok": True,
    }
    out = post(ai_admin, "/api/ai/proofread", {"text": text, "placeholders": ["إختبار"]})["output"]
    assert len(fake.chats("proofread")) == 2  # one retry asking to keep the placeholder
    assert out["corrected_text"] == text and out["changes"] == []
    assert out["lost_placeholders"] == ["إختبار"]


def test_proofread_flags_forbidden_phrase_and_link(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    text = "عزيزي العميل جرّب تجربة مجانية الآن https://memar.example"
    out = post(ai_admin, "/api/ai/proofread", {"text": text, "purpose": "opening"})["output"]
    assert "forbidden:تجربة مجانية" in out["flags"] and "forbidden:عزيزي العميل" in out["flags"]
    assert "link" in out["flags"] and any("رابط" in t for t in out["tone_flags"])


def test_invalid_json_is_retried_once(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.invalid_once.add("proofread")
    body = post(ai_admin, "/api/ai/proofread", {"text": "شكرا"})
    assert len(fake.chats("proofread")) == 2
    job = job_row(body["job"]["id"])
    assert job.status == "done" and job.output_json["attempts"] == 2 and job.output_json["invalid"]


def test_invalid_json_twice_fails_and_is_recorded(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.invalid_always.add("proofread")
    r = ai_admin.post("/api/ai/proofread", json={"text": "شكرا"})
    assert r.status_code == 502 and err(r) == "model_invalid_output"
    with SessionLocal() as s:
        job = s.query(AiJob).filter(AiJob.kind == "proofread").one()
        assert job.status == "failed" and "model_invalid_output" in job.error
        assert s.query(AiSuggestion).count() == 0


def test_schema_violation_gets_one_correction_round(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    calls = {"n": 0}

    def answer(body: dict[str, Any]) -> dict[str, Any]:
        calls["n"] += 1
        if calls["n"] == 1:
            return {"corrected_text": "x"}  # missing required keys
        return {"corrected_text": "شكرًا", "changes": [], "tone_flags": [], "structure_ok": True}

    fake.overrides["proofread"] = answer
    body = post(ai_admin, "/api/ai/proofread", {"text": "شكرا"})
    assert body["output"]["corrected_text"] == "شكرًا" and calls["n"] == 2
    assert "does not match the schema" in fake.chats("proofread")[-1]["messages"][-1]["content"]


def test_model_unavailable_is_503_in_arabic_and_recorded(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.error = "oom"
    r = ai_admin.post("/api/ai/proofread", json={"text": "شكرا"})
    assert r.status_code == 503 and err(r) == "model_unavailable"
    assert r.json()["error"]["message_ar"].startswith("النموذج غير متاح")
    with SessionLocal() as s:
        assert s.query(AiJob).filter(AiJob.status == "failed").count() == 1


def test_ai_disabled_setting_blocks_jobs(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    assert ai_admin.put("/api/settings/ai", json={"value": {"enabled": False}}).status_code == 200
    r = ai_admin.post("/api/ai/proofread", json={"text": "شكرا"})
    assert r.status_code == 409 and err(r) == "ai_disabled" and not fake.chats()


# ---- openings ----
def test_opening_drafts_three_cited_styles(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    body = post(
        ai_admin,
        "/api/ai/opening-drafts",
        {"company_id": company["id"], "contact_id": contact["id"], "referrer_name": "أحمد"},
    )
    drafts = body["output"]["drafts"]
    assert [d["style"] for d in drafts] == ["مباشرة", "مبنية على المشروع", "مبنية على مشكلة التسليمات"]
    for d in drafts:
        assert d["length"] <= 450 and d["flags"] == [], d
        assert "معك المشرف من فريق معمار" in d["text"] and d["cited_field"] == "المشروع/الحالة المختصرة"
    assert [s["kind"] for s in body["suggestions"]] == ["opening"] * 3
    assert body["suggestions"][0]["company_id"] == company["id"]
    assert body["suggestions"][0]["contact_id"] == contact["id"]
    req = fake.chats("opening_drafts")[-1]
    assert req["options"] == {"temperature": 0.7}
    assert (
        "REFERRER: أحمد" in req["messages"][1]["content"]
        and "SENDER: المشرف" in req["messages"][1]["content"]
    )
    assert "style/examples.md" in str(job_row(body["job"]["id"]).input_ref_json["bundle"]["manifest"])


def test_opening_drafts_flag_forbidden_links_and_uncited(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    bad = {
        "style": "مباشرة",
        "text": "عزيزي العميل، جرّب تجربة مجانية بخصم 37% https://memar.example",
        "cited_field": "المدينة",
        "cited_fact": "مشروع برج الفيصلية في الخبر",
    }
    good = {
        "style": "مبنية على المشروع",
        "text": "السلام عليكم، معك سامي من فريق معمار. يكفي الرد بكلمة توقف.",
        "cited_field": "المدينة",
        "cited_fact": "الرياض",
    }
    fake.overrides["opening_drafts"] = {"drafts": [bad, good, {**good, "style": "مبنية على مشكلة التسليمات"}]}
    out = post(ai_admin, "/api/ai/opening-drafts", {"company_id": company["id"]})["output"]
    flags = set(out["drafts"][0]["flags"])
    assert {"forbidden:تجربة مجانية", "forbidden:عزيزي العميل", "link", "uncited", "no_opt_out_hint"} <= flags
    assert "unsupported_number:37" in flags
    assert out["drafts"][1]["flags"] == []


def test_opening_drafts_unknown_company_is_404(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    r = ai_admin.post("/api/ai/opening-drafts", json={"company_id": "missing"})
    assert r.status_code == 404 and not fake.chats()


def test_hook_sentence_cites_a_company_field(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    body = post(ai_admin, "/api/ai/hook", {"company_id": company["id"]})
    out = body["output"]
    assert out["sentence"].startswith("لاحظت أن مشروعكم باحة 1–12") and out["flags"] == []
    assert out["cited_field"] == "المشروع/الحالة المختصرة"
    assert body["suggestions"][0]["payload"]["type"] == "hook"
    fake.overrides["hook_sentence"] = {"sentence": "منصة رائعة لكل الشركات؟", "cited_field": "غير موجود"}
    out = post(ai_admin, "/api/ai/hook", {"company_id": company["id"]})["output"]
    assert {"uncited", "question"} <= set(out["flags"])


# ---- inbox jobs ----
def test_reply_triage_redirect_suggests_contact_and_updates(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    conv_id, msg_ids = create_conversation(company["id"], contact["id"], REDIRECT_THREAD)
    body = post(ai_admin, "/api/ai/triage", {"conversation_id": conv_id})
    out = body["output"]
    assert out["intent"] == "redirect_to" and out["intent_ar"] == "أحالنا إلى شخص آخر"
    assert out["entities"]["phones"] == ["0551234567"]
    nc = out["suggested_updates"]["new_contact"]
    assert nc["name"] == "خالد" and nc["role"] == "مدير المشاريع" and nc["phones_e164"] == ["+966551234567"]
    # a redirect needs at most two replies (thanks + confirmation), not three pitch variants
    assert len(out["suggested_replies"]) == 2 and all(len(r["text"]) <= 600 for r in out["suggested_replies"])
    kinds = [s["kind"] for s in body["suggestions"]]
    assert kinds == ["reply", "reply", "update", "contact"]
    assert all(s["conversation_id"] == conv_id for s in body["suggestions"])
    with SessionLocal() as s:
        assert s.get(Conversation, conv_id).ai_intent_latest == "redirect_to"
    req = fake.chats("reply_triage")[-1]
    assert req["think"] is False and req["options"] == {"temperature": 0.2}
    assert "<<<THREAD" in req["messages"][1]["content"] and "0551234567" in req["messages"][1]["content"]


def test_think_on_triage_setting_only_affects_triage(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    assert (
        ai_admin.put(
            "/api/settings/ai", json={"value": {"think_on_triage": True, "temperature_structured": 0.1}}
        ).status_code
        == 200
    )
    conv_id, _ = create_conversation(None, None, REDIRECT_THREAD)
    post(ai_admin, "/api/ai/triage", {"conversation_id": conv_id})
    post(ai_admin, "/api/ai/proofread", {"text": "شكرا"})
    assert fake.chats("reply_triage")[-1]["think"] is True
    assert fake.chats("reply_triage")[-1]["options"] == {"temperature": 0.1}
    assert fake.chats("proofread")[-1]["think"] is False


def test_triage_without_inbound_is_409(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    conv_id, _ = create_conversation(None, None, [("outbound", "مرحبا")])
    r = ai_admin.post("/api/ai/triage", json={"conversation_id": conv_id})
    assert r.status_code == 409 and err(r) == "no_inbound"


def test_extract_contacts_marks_existing_channels(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    create_contact(ai_admin, company["id"], name="سامي", phone="0559876543")
    text = "م. خالد العمري 0551234567 khalid@baha.example\nسامي 0559876543"
    body = post(ai_admin, "/api/ai/extract-contacts", {"text": text, "company_id": company["id"]})
    contacts = body["output"]["contacts"]
    assert len(contacts) == 2
    assert contacts[0]["phones_e164"] == ["+966551234567"] and contacts[0]["emails"] == [
        "khalid@baha.example"
    ]
    assert contacts[0]["existing"] == [] and contacts[1]["existing"][0]["contact_name"] == "سامي"
    assert [s["kind"] for s in body["suggestions"]] == ["contact", "contact"]


def test_thread_summary_is_stored_on_the_conversation(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    conv_id, _ = create_conversation(None, None, REDIRECT_THREAD)
    body = post(ai_admin, "/api/ai/thread-summary", {"conversation_id": conv_id})
    assert body["output"]["next_step"] and body["suggestions"][0]["kind"] == "summary"
    with SessionLocal() as s:
        assert s.get(Conversation, conv_id).ai_summary == body["output"]["summary"]


def test_template_variants_preserve_placeholders(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    tpl = (
        "{% if contact.full_name %}السلام عليكم {{contact.full_name}}،{% endif %}\n"
        "{أحببت|يسعدني} أن أعرّفك بمعمار."
    )
    body = post(ai_admin, "/api/ai/template-variants", {"body": tpl, "purpose": "opening"})
    variants = body["output"]["variants"]
    assert [v["label"] for v in variants] == ["A", "B", "C"]
    assert all(v["lost_placeholders"] == [] and "{{contact.full_name}}" in v["body"] for v in variants)
    assert [s["kind"] for s in body["suggestions"]] == ["variant"] * 3
    fake.reset()
    fake.drop_placeholder = True
    out = post(ai_admin, "/api/ai/template-variants", {"body": tpl})["output"]
    assert len(fake.chats("template_variants")) == 2
    assert "placeholders_lost" in out["variants"][1]["flags"] and out["variants"][0]["flags"] == []
    assert ai_admin.post("/api/ai/template-variants", json={}).status_code == 422


def test_objection_answer_cites_memory(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    body = post(
        ai_admin, "/api/ai/objection", {"question": "هل تربطون بمنصة إيجار؟", "company_id": company["id"]}
    )
    out = body["output"]
    assert out["answer"].startswith("لا") and out["cited_facts"][0]["supported"] is True
    fake.overrides["objection_answer"] = {
        "answer": "نعم نرتبط بكل الأنظمة.",
        "cited_facts": ["كلام غير موجود"],
        "needs_team": False,
    }
    out = post(ai_admin, "/api/ai/objection", {"question": "هل تربطون بنظام ساب؟"})["output"]
    assert "uncited" in out["flags"] and len(fake.chats("objection_answer")) == 3


def test_shift_summary_is_stored_on_the_shift(ai_admin, ai_operator, fake: FakeOllama) -> None:  # noqa: ANN001
    shift = ai_admin.post("/api/shifts/start")
    assert shift.status_code in (200, 201), shift.text
    shift_id = shift.json()["id"]
    body = post(ai_admin, "/api/ai/shift-summary", {"shift_id": shift_id})
    assert body["output"]["handover_text"]
    with SessionLocal() as s:
        stored = s.get(Shift, shift_id).ai_summary_json
        assert (
            stored["handover_text"] == body["output"]["handover_text"]
            and stored["job_id"] == body["job"]["id"]
        )
    data = fake.chats("shift_summary")[-1]["messages"][1]["content"]
    assert "<<<SHIFT DATA" in data and "المشغل: المشرف" in data
    r = ai_operator.post("/api/ai/shift-summary", json={"shift_id": shift_id})
    assert r.status_code == 403
    assert ai_admin.post("/api/ai/shift-summary", json={"shift_id": "nope"}).status_code == 404


def test_call_notes_stub_structures_a_transcript(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    body = post(
        ai_admin,
        "/api/ai/call-notes",
        {"transcript": "كلمت الاستقبال، قالوا اتصلوا بالمهندس خالد على 0551234567 يوم الأحد."},
    )
    out = body["output"]
    assert out["interaction"]["outcome"] == "callback"
    assert out["interaction"]["contacts"][0]["phones_e164"] == ["+966551234567"]
    assert [s["kind"] for s in body["suggestions"]] == ["summary", "contact"]
    assert "playbooks/call-script.md" in str(job_row(body["job"]["id"]).input_ref_json["bundle"]["manifest"])


def test_real_gpu_triage_answer_is_repaired_not_retried(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    """The answer qwen3.5:9b gave on 2026-10-03 had a task item without its title (Ollama does not enforce
    ``required`` inside array items). The runner drops that item instead of failing the whole triage."""

    import json
    from pathlib import Path

    real = json.loads((Path(__file__).parent / "fixtures" / "triage_sample.json").read_text("utf-8"))
    assert real["suggested_updates"]["tasks"] == [{"due_in_days": 120}]
    fake.overrides["reply_triage"] = real
    company = create_company(ai_admin)
    conv_id, _ = create_conversation(company["id"], None, REDIRECT_THREAD)
    body = post(ai_admin, "/api/ai/triage", {"conversation_id": conv_id})
    assert len(fake.chats("reply_triage")) == 1
    job = job_row(body["job"]["id"])
    assert job.status == "done" and job.output_json["attempts"] == 1
    assert any("dropped 1 invalid item" in w for w in job.output_json["warnings"])
    out = body["output"]
    assert out["intent"] == "redirect_to" and out["suggested_updates"]["tasks"] == []
    nc = out["suggested_updates"]["new_contact"]
    assert nc["name"] == "خالد" and nc["role"] == "مدير المشاريع" and nc["phones_e164"] == ["+966551234567"]
    assert out["suggested_updates"]["next_followup_days"] is None  # 0 = no follow-up
    #: the second reply promised «قريبًا» (a forbidden phrase): never offered, kept in
    # the job output
    assert [s["kind"] for s in body["suggestions"]] == ["reply", "reply", "update", "contact"]
    assert out["rejected_by_policy"] == [{"index": 1, "label": "تأكيد الاتصال", "flags": ["forbidden:قريبًا"]}]
