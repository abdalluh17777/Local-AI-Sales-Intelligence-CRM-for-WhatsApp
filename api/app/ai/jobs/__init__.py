"""AI jobs (SPEC section 8). Each job has ``prompts/<kind>.md`` (with a ``version:`` header) and
``schemas/<kind>.json``; :func:`run_job` runs one."""

from __future__ import annotations

from app.ai.jobs.base import JobSpec, load_prompt, prompt_version
from app.ai.jobs.call_note_structure import CallNoteStructure
from app.ai.jobs.contact_extract import ContactExtract
from app.ai.jobs.daily_digest import DailyDigest
from app.ai.jobs.email_draft import EmailDraft
from app.ai.jobs.hook_sentence import HookSentence
from app.ai.jobs.objection_answer import ObjectionAnswer
from app.ai.jobs.opening_drafts import OpeningDrafts
from app.ai.jobs.proofread import Proofread
from app.ai.jobs.reply_triage import ReplyTriage
from app.ai.jobs.runner import RunResult, run_job, run_job_ex
from app.ai.jobs.shift_summary import ShiftSummary
from app.ai.jobs.template_variants import TemplateVariants
from app.ai.jobs.thread_summary import ThreadSummary
from app.core.errors import AppError

JOBS: dict[str, JobSpec] = {
    spec.kind: spec
    for spec in (
        Proofread(),
        HookSentence(),
        OpeningDrafts(),
        ReplyTriage(),
        ContactExtract(),
        ThreadSummary(),
        TemplateVariants(),
        ObjectionAnswer(),
        ShiftSummary(),
        DailyDigest(),
        CallNoteStructure(),
        EmailDraft(),
    )
}


def get_spec(kind: str) -> JobSpec:
    spec = JOBS.get(kind)
    if spec is None:
        raise AppError("unknown_job", "مهمة ذكاء اصطناعي غير معروفة", 404, {"kind": kind})
    return spec


def prompt_versions() -> dict[str, str]:
    return {kind: prompt_version(kind) for kind in JOBS}


__all__ = ["JOBS", "RunResult", "get_spec", "load_prompt", "prompt_versions", "run_job", "run_job_ex"]
