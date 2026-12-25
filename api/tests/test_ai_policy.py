"""One policy for every AI text. A table test over every flag × every job that
writes a
customer-facing text, the unattended rule of the campaign hook, and a scan of the jobs' source so a new flag
cannot
ship without a decision."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

from app.ai import hooks, policy
from app.ai.jobs import base as jobs_base
from app.ai.jobs.base import Prepared
from app.ai.jobs.email_draft import EmailDraft
from app.ai.jobs.hook_sentence import HookSentence
from app.ai.jobs.objection_answer import ObjectionAnswer
from app.ai.jobs.opening_drafts import OpeningDrafts
from app.ai.jobs.reply_triage import UNGROUNDED, ReplyTriage
from app.ai.jobs.template_variants import TemplateVariants

JOBS_DIR = Path(jobs_base.__file__).resolve().parent

# One example of every flag the jobs raise (prefixed flags with a sample argument).
UNIVERSE = [
    "too_long",
    "forbidden:سارع",
    "link",
    "not_arabic",
    "unsupported_number:300",
    "internal_leak",
    "unsupported_claim",
    "uncited",
    "no_identity",
    "no_opt_out_hint",
    "placeholders_lost",
    "question",
    "empty",
    "dialect:ابغى",
    "opt_out",
    "ungrounded_entity",
    "name_not_in_text",
    "phone_not_in_text",
]


def _triage(flag: str) -> tuple[Any, dict[str, Any], Prepared]:
    upd = {k: None for k in ("lifecycle_stage", "deal_stage_hint", "next_followup_days", "new_contact")}
    output = {
        "intent": "question",
        "interest_score": 5,
        "summary": "",
        "suggested_replies": [{"label": "رد", "text": "نص", "flags": [flag]}],
        "suggested_updates": {**upd, "tasks": [], "opt_out": False},
    }
    return ReplyTriage(), output, Prepared("reply_triage", "", refs={"conversation_id": "C"})


def _opening(flag: str) -> tuple[Any, dict[str, Any], Prepared]:
    drafts = {"drafts": [{"style": "مباشرة", "text": "نص", "flags": [flag]}]}
    return OpeningDrafts(), drafts, Prepared("o", "")


def _hook(flag: str) -> tuple[Any, dict[str, Any], Prepared]:
    return HookSentence(), {"sentence": "نص", "cited_field": "", "flags": [flag]}, Prepared("h", "")


def _objection(flag: str) -> tuple[Any, dict[str, Any], Prepared]:
    output = {"answer": "نص", "cited_facts": [], "needs_team": False, "flags": [flag]}
    return ObjectionAnswer(), output, Prepared("a", "", ctx={"question": "س"})


def _email(flag: str) -> tuple[Any, dict[str, Any], Prepared]:
    output = {"subject": "ع", "body_text": "نص", "body_markdown": "نص", "cited_fact": "", "flags": [flag]}
    return EmailDraft(), output, Prepared("e", "")


def _variants(flag: str) -> tuple[Any, dict[str, Any], Prepared]:
    variant = {"label": "A", "body": "نص", "note": "", "lost_placeholders": [], "flags": [flag]}
    return TemplateVariants(), {"variants": [variant]}, Prepared("v", "")


JOBS = {
    "reply_triage": (_triage, "reply"),
    "opening_drafts": (_opening, "opening"),
    "hook_sentence": (_hook, "opening"),
    "objection_answer": (_objection, "reply"),
    "email_draft": (_email, "email"),
    "template_variants": (_variants, "variant"),
}


def test_every_flag_is_classified() -> None:
    for flag in UNIVERSE:
        assert policy.classify(flag) is not None, flag
    assert policy.classify("brand_new_flag") is None


def _flags_in_source() -> set[str]:
    """Flag literals the jobs append (``flags.append("x")``, ``f"x:{…}"``) and the flag constants they use."""

    found: set[str] = set()
    for path in JOBS_DIR.glob("*.py"):
        text = path.read_text(encoding="utf-8")
        found |= set(re.findall(r'(?:flags|rf)\.append\(\s*"([a-z_]+)"', text))
        found |= {m + ":x" for m in re.findall(r'(?:flags|rf)\.append\(\s*f"([a-z_]+):', text)}
        found |= {m + ":x" for m in re.findall(r'\[f"([a-z_]+):\{', text)}
    return found | {jobs_base.INTERNAL_LEAK, jobs_base.UNSUPPORTED_CLAIM, UNGROUNDED}


def test_every_flag_a_job_raises_has_a_policy_decision() -> None:
    raised = _flags_in_source()
    assert {"too_long", "uncited", "forbidden:x", "unsupported_number:x", "dialect:x", "question"} <= raised
    unknown = sorted(f for f in raised if policy.classify(f) is None)
    assert unknown == [], "flags without a policy decision (add them to app/ai/policy.py)"


@pytest.mark.parametrize("job", sorted(JOBS))
@pytest.mark.parametrize("flag", UNIVERSE)
def test_policy_table_every_flag_times_every_job(job: str, flag: str) -> None:
    build, kind = JOBS[job]
    spec, output, prep = build(flag)
    offered = [d for d in spec.suggestions(output, prep) if d.kind == kind]
    cls = policy.classify(flag)
    assert len(offered) == (0 if cls == "hard" else 1), (job, flag)
    if offered:
        payload_flags = offered[0].payload.get("flags") or []
        assert policy.needs_edit(payload_flags) == (cls == "soft"), (job, flag)


@pytest.mark.parametrize("flag", UNIVERSE)
def test_a_campaign_hook_is_used_only_without_hard_or_soft_flags(flag: str) -> None:
    out = hooks.hook_outcome({"sentence": "لاحظت أن مشروعكم في الرياض.", "flags": [flag]}, "J")
    cls = policy.classify(flag)
    assert (out["sentence"] is None) == (cls in ("hard", "soft")), flag
    assert out["dropped"] == (cls in ("hard", "soft")) and out["job_id"] == "J"
    assert policy.usable_unedited([flag]) == (cls == "info")


def test_the_web_mirror_has_the_same_sets() -> None:
    root = Path(jobs_base.__file__).resolve().parents[4]
    web = root / "web" / "src" / "features" / "shared-wa" / "aiPolicy.ts"
    text = web.read_text(encoding="utf-8")

    def ts_set(name: str) -> set[str]:
        m = re.search(rf"const {name} = new Set\(\[([^\]]*)\]\)", text)
        assert m, name
        return set(re.findall(r'"([^"]+)"', m.group(1)))

    def ts_list(name: str) -> tuple[str, ...]:
        m = re.search(rf"const {name} = \[([^\]]*)\]", text)
        assert m, name
        return tuple(re.findall(r'"([^"]+)"', m.group(1)))

    assert ts_set("HARD") == set(policy.HARD_FLAGS) and ts_list("HARD_PREFIXES") == policy.HARD_PREFIXES
    assert ts_set("SOFT") == set(policy.SOFT_FLAGS) and ts_list("SOFT_PREFIXES") == policy.SOFT_PREFIXES
