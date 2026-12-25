"""AI grounding end to end.

* a campaign hook flagged ``uncited`` / ``unsupported_number:*`` (or any hard flag) is dropped; the
  message renders without it, the recipient turns yellow with ``ai_hook_dropped`` and the flags, and the
  render
  metadata keeps the hook job id and flags.
* one offer policy for every job: hard flags (``forbidden:*``, ``placeholders_lost``, ``internal_leak``,
  ``unsupported_claim``, ``link`` in a first message) are never stored as suggestions (the job output lists
  them under ``rejected_by_policy``); soft flags are stored with ``needs_edit`` and must be edited before use.
"""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama / tests.test_email)
from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import select

from app.ai import hooks, policy
from app.db.session import SessionLocal
from app.models import AiJob, AiSuggestion
from tests.conftest import err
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
from tests.fixtures.gateway import connected_account, person
from tests.test_campaigns_api import campaign, plan, recipients, template
from tests.test_email import FakeSMTP, configure, smtp  # noqa: F401

FORBIDDEN_REPLY = "سنضيف الربط مع إيجار قريبًا إن شاء الله."
CLEAN_REPLY = "شكرًا لك، يسعدنا ترتيب عرض توضيحي على مشروعكم."
ENGLISH_REPLY = "Thank you, we will call you tomorrow."


# ---- the policy itself -------------------------------------------------------------------------------------
def test_offer_policy_classifies_flags() -> None:
    hard = ["forbidden:قريبًا", "placeholders_lost", "internal_leak", "unsupported_claim", "link"]
    soft = ["too_long", "uncited", "no_identity", "no_opt_out_hint", "dialect:ابغى", "not_arabic", "question"]
    for flag in hard:
        assert not policy.offerable([flag]) and policy.hard_flags([flag]) == [flag]
    for flag in [*soft, "unsupported_number:300"]:
        assert policy.offerable([flag]) and policy.needs_edit([flag])
    assert policy.offerable(["opt_out", "ungrounded_entity"]) and not policy.needs_edit(["opt_out"])
    item = policy.mark({"flags": ["uncited", "forbidden:سارع"]})
    assert item["offerable"] is False and item["needs_edit"] is True


# ---- campaign hooks ----------------------------------------------------------------------------------
def _render_one(ai_admin: Any, company_name: str, phone: str) -> dict[str, Any]:  # noqa: ANN401
    acc = connected_account()
    p = person(ai_admin, company_name, phone)
    tpl = template(ai_admin, "السلام عليكم {{ contact.first_name }}، {{ ai_hook }} معكم فريق معمار.")
    cid = campaign(ai_admin, tpl["id"], wa_account_ids=[acc], personalization_mode="variables+ai_hook")["id"]
    ai_admin.post(f"/api/campaigns/{cid}/audience", json={"filter": {"company_ids": [p["company_id"]]}})
    assert plan(ai_admin, cid).status_code == 200
    r = ai_admin.post(f"/api/campaigns/{cid}/render")
    assert r.status_code == 200, r.text
    ai_admin.portal.call(hooks.drain)
    rec = recipients(ai_admin, cid)[p["company_id"]]
    rec["campaign_id"] = cid
    return rec


@pytest.mark.parametrize(
    ("sentence", "cited_field", "flag"),
    [
        ("لاحظت أن مشروعكم في الرياض في مرحلة الهيكل.", "المشروع/الحالة المختصرة", "uncited"),
        ("لاحظت أن لديكم أكثر من 300 وحدة في الرياض.", "المدينة", "unsupported_number:300"),
        ("لاحظت أن مشروعكم في الرياض، سارع بالتواصل معنا.", "المدينة", "forbidden:سارع"),
    ],
)
def test_a_flagged_hook_is_dropped_and_the_recipient_is_yellow(
    ai_admin,
    fake: FakeOllama,
    sentence: str,
    cited_field: str,
    flag: str,  # noqa: ANN001
) -> None:
    fake.overrides["hook_sentence"] = {"sentence": sentence, "cited_field": cited_field}
    rec = _render_one(ai_admin, "شركة الهيكل للمقاولات", "0551119001")
    assert rec["ai_hook"] is None
    assert rec["rendered_text"] == "السلام عليكم خالد، معكم فريق معمار."  # the template without the hook
    assert rec["color"] == "yellow"
    reasons = {r["code"]: r for r in rec["preflight"]["reasons"]}
    assert "ai_hook_missing" not in reasons
    dropped = reasons["ai_hook_dropped"]
    assert dropped["level"] == "yellow" and flag in dropped["detail"]["flags"]
    meta = rec["render"]["ai_hook"]
    assert meta["dropped"] is True and flag in meta["flags"] and meta["job_id"]
    with SessionLocal() as s:
        job = s.get(AiJob, meta["job_id"])
        assert job is not None and job.kind == "hook_sentence" and flag in job.output_json["flags"]
    # the operator may still approve the template-only text
    r = ai_admin.patch(
        f"/api/campaigns/{rec['campaign_id']}/recipients/{rec['id']}", json={"status": "approved"}
    )
    assert r.status_code == 200 and r.json()["status"] == "approved"


def test_a_grounded_hook_is_used_with_its_job_id(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.overrides["hook_sentence"] = {"sentence": "لاحظت أن نشاطكم في الرياض.", "cited_field": "المدينة"}
    rec = _render_one(ai_admin, "شركة الرياض للتطوير", "0551119002")
    assert rec["ai_hook"] == "لاحظت أن نشاطكم في الرياض."
    assert "لاحظت أن نشاطكم في الرياض." in rec["rendered_text"]
    codes = {r["code"] for r in rec["preflight"]["reasons"]}
    assert not codes & {"ai_hook_dropped", "ai_hook_missing"}
    assert rec["render"]["ai_hook"]["dropped"] is False and rec["render"]["ai_hook"]["job_id"]


def test_hook_outcome_rules() -> None:
    assert hooks.hook_outcome({"sentence": "جملة", "flags": []}, "J")["sentence"] == "جملة"
    for flags in (["uncited"], ["unsupported_number:12"], ["link"], ["internal_leak"], ["question"]):
        out = hooks.hook_outcome({"sentence": "جملة", "flags": flags}, "J")
        assert (
            out["sentence"] is None and out["dropped"] and out["drop_flags"] == flags and out["job_id"] == "J"
        )
    assert hooks.hook_outcome({"sentence": "", "flags": []}, None)["drop_flags"] == ["empty"]


# ---- suggestions -------------------------------------------------------------------------------------
def _triage_with(  # noqa: ANN001
    ai_admin, fake: FakeOllama, replies: list[str], thread: list[tuple[str, str]], n: int = 1
) -> dict[str, Any]:
    def answer(body: dict[str, Any]) -> dict[str, Any]:
        return {
            "intent": "question",
            "interest_score": 50,
            "entities": {
                k: [] for k in ("names", "roles", "phones", "emails", "dates", "projects", "objections")
            },
            "summary": "سأل العميل عن الربط.",
            "suggested_replies": [{"label": f"رد {i}", "text": t} for i, t in enumerate(replies)],
            "suggested_updates": {
                "lifecycle_stage": "none",
                "deal_stage_hint": "",
                "next_followup_days": 0,
                "tasks": [],
                "new_contact": {"name": "", "role": "", "phone": "", "email": ""},
                "opt_out": False,
            },
            "needs_attention": False,
        }

    fake.overrides["reply_triage"] = answer
    company = create_company(ai_admin, name=f"شركة باحة المشاريع {n}")
    contact = create_contact(ai_admin, company["id"], phone=f"055987654{n}")
    jid = f"96655987654{n}@s.whatsapp.net"
    conv_id, _ = create_conversation(company["id"], contact["id"], thread, jid=jid)
    r = ai_admin.post("/api/ai/triage", json={"conversation_id": conv_id})
    assert r.status_code == 200, r.text
    return r.json()


def test_a_forbidden_reply_is_never_offered(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    body = _triage_with(ai_admin, fake, [FORBIDDEN_REPLY, CLEAN_REPLY, CLEAN_REPLY], REDIRECT_THREAD)
    replies = [s for s in body["suggestions"] if s["kind"] == "reply"]
    assert len(replies) == 2 and all(s["payload"]["text"] == CLEAN_REPLY for s in replies)
    assert all(s["payload"]["offerable"] and not s["payload"]["needs_edit"] for s in replies)
    held = body["output"]["rejected_by_policy"]
    assert held == [{"index": 0, "label": "رد 0", "flags": ["forbidden:قريبًا"]}]
    with SessionLocal() as s:
        texts = [x.payload_json.get("text") for x in s.scalars(select(AiSuggestion))]
        assert FORBIDDEN_REPLY not in texts
        job = s.get(AiJob, body["job"]["id"])
        assert job.output_json["result"]["rejected_by_policy"] == held  # kept for the audit


def test_a_soft_flagged_reply_must_be_edited_before_use(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    body = _triage_with(ai_admin, fake, [ENGLISH_REPLY, CLEAN_REPLY, CLEAN_REPLY], REDIRECT_THREAD)
    soft = next(
        s for s in body["suggestions"] if s["kind"] == "reply" and s["payload"]["text"] == ENGLISH_REPLY
    )
    assert soft["payload"]["flags"] == ["not_arabic"] and soft["payload"]["needs_edit"] is True
    r = ai_admin.post(f"/api/ai/suggestions/{soft['id']}/accept", json={})
    assert r.status_code == 409 and err(r) == "edit_required"
    r = ai_admin.post(f"/api/ai/suggestions/{soft['id']}/accept", json={"final_text": ENGLISH_REPLY + "  "})
    assert r.status_code == 409 and err(r) == "edit_required"
    r = ai_admin.post(
        f"/api/ai/suggestions/{soft['id']}/accept", json={"final_text": "شكرًا لك، سنتصل بك غدًا إن شاء الله."}
    )
    assert r.status_code == 200 and r.json()["suggestion"]["decision"] == "edited"
    clean = next(
        s for s in body["suggestions"] if s["kind"] == "reply" and s["payload"]["text"] == CLEAN_REPLY
    )
    assert ai_admin.post(f"/api/ai/suggestions/{clean['id']}/accept", json={}).status_code == 200


def test_a_link_is_a_hard_flag_only_in_a_first_message(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    link_reply = "شكرًا لك، التفاصيل في www.memar.example"
    inbound_only = [("inbound", "السلام عليكم، ما هي منصتكم؟")]
    first = _triage_with(ai_admin, fake, [link_reply, CLEAN_REPLY, CLEAN_REPLY], inbound_only)
    assert [s["payload"]["text"] for s in first["suggestions"] if s["kind"] == "reply"] == [CLEAN_REPLY] * 2
    assert first["output"]["rejected_by_policy"][0]["flags"] == ["link"]
    later = _triage_with(ai_admin, fake, [link_reply, CLEAN_REPLY, CLEAN_REPLY], REDIRECT_THREAD, n=2)
    texts = [s["payload"]["text"] for s in later["suggestions"] if s["kind"] == "reply"]
    assert link_reply in texts  # we already wrote to this customer: a link is allowed


def test_opening_drafts_with_a_forbidden_phrase_are_not_offered(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    good = (
        "السلام عليكم،\nمعك عبدالله من فريق معمار.\nلاحظت أن لديكم مشروعات تحت الإنشاء.\n"
        "وإن لم يكن الموضوع مناسبًا يكفي الرد بكلمة توقف."
    )
    drafts = [
        {"style": "مباشرة", "text": good + "\nسارع قبل فوات الأوان.", "cited_field": "x", "cited_fact": "x"},
        {"style": "مبنية على المشروع", "text": good, "cited_field": "x", "cited_fact": "x"},
        {"style": "مبنية على مشكلة التسليمات", "text": good, "cited_field": "x", "cited_fact": "x"},
    ]
    fake.overrides["opening_drafts"] = {"drafts": drafts}
    body = ai_admin.post("/api/ai/opening-drafts", json={"company_id": company["id"]}).json()
    assert len(body["suggestions"]) == 2
    assert all(s["payload"]["needs_edit"] for s in body["suggestions"])  # «x» is not a cited fact: uncited
    assert body["output"]["rejected_by_policy"][0]["style"] == "مباشرة"


def test_a_variant_that_breaks_a_placeholder_is_never_offered(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.drop_placeholder = True  # variant B drops its placeholder on both attempts
    body = ai_admin.post(
        "/api/ai/template-variants",
        json={"body": "السلام عليكم {{ contact.first_name }}، معكم فريق معمار.", "purpose": "followup"},
    ).json()
    labels = sorted(s["payload"]["label"] for s in body["suggestions"])
    assert labels == ["A", "C"]
    assert body["output"]["rejected_by_policy"] == [
        {"index": 1, "label": "B", "flags": ["placeholders_lost"]}
    ]


def test_email_drafts_follow_the_policy(ai_admin, fake: FakeOllama, smtp: FakeSMTP) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    fake.overrides["email_draft"] = {
        "subject": "منصة معمار",
        "body_text": "السلام عليكم، سارع بالاشتراك.",
        "body_markdown": "السلام عليكم، سارع بالاشتراك.",
        "cited_fact": "",
    }
    body = ai_admin.post("/api/email/draft", json={"company_id": company["id"], "purpose": "followup"}).json()
    assert body["suggestions"] == [] and body["output"]["offerable"] is False
    fake.overrides["email_draft"] = {
        "subject": "منصة معمار",
        "body_text": "Hello, this is the sales team.",
        "body_markdown": "Hello, this is the sales team.",
        "cited_fact": "",
    }
    body = ai_admin.post("/api/email/draft", json={"company_id": company["id"], "purpose": "followup"}).json()
    [suggestion] = body["suggestions"]
    assert suggestion["payload"]["needs_edit"] is True and "not_arabic" in suggestion["payload"]["flags"]
    configure(ai_admin)
    send = {
        "to_email": "sami@baha.example",
        "contact_id": contact["id"],
        "subject": "منصة معمار",
        "suggestion_id": suggestion["id"],
    }
    r = ai_admin.post("/api/email/send", json={**send, "body_text": "Hello, this is the sales team."})
    assert r.status_code == 409 and err(r) == "edit_required" and smtp.sent == []
    r = ai_admin.post("/api/email/send", json={**send, "body_text": "السلام عليكم، معكم فريق معمار."})
    assert r.status_code == 200, r.text
    with SessionLocal() as s:
        assert s.get(AiSuggestion, suggestion["id"]).decision == "edited"
