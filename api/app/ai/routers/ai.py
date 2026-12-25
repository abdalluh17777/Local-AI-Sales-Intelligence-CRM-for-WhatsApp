"""AI endpoints (``/api/ai``): jobs, suggestions, digest, model status.

Routes that call the model are ``async`` and use the lock-free :mod:`app.ai.deps` session, so a generation of
several seconds never holds the database write lock. Accept/reject are ordinary write requests.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.ai import keeper, runtime
from app.ai import suggestions as suggestions_service
from app.ai.deps import AiAdmin, AiDB, AiUser
from app.ai.dto import (
    AcceptIn,
    AiJobDetailOut,
    AiJobOut,
    AiResultOut,
    CallNotesIn,
    ConversationIn,
    DecisionOut,
    DigestOut,
    ExtractContactsIn,
    HookIn,
    JobsOut,
    KeeperOut,
    ObjectionIn,
    OpeningDraftsIn,
    ProofreadIn,
    RejectIn,
    ShiftSummaryIn,
    StatusOut,
    SuggestionList,
    SuggestionOut,
    TemplateVariantsIn,
)
from app.ai.jobs import prompt_versions, run_job_ex
from app.ai.jobs.runner import job_result
from app.ai.service import cached_digest, latency_stats, list_jobs, result_out
from app.core.deps import DB, CurrentUser, RequestCtx, split_multi
from app.core.errors import AppError, forbidden
from app.core.time import riyadh_today
from app.models.ai import AiJob, AiSuggestion
from app.models.identity import Shift
from app.schemas.common import ERROR_RESPONSES

router = APIRouter(prefix="/ai", tags=["ai"], responses=ERROR_RESPONSES)


# --------------------------------------------------------------------------------------------------------
# Jobs
# --------------------------------------------------------------------------------------------------------
@router.post("/proofread", response_model=AiResultOut)
async def proofread(body: ProofreadIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(db, "proofread", body.model_dump(), actor_user_id=user.id)
    return result_out(res)


@router.post("/opening-drafts", response_model=AiResultOut)
async def opening_drafts(body: OpeningDraftsIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(db, "opening_drafts", body.model_dump(), actor_user_id=user.id)
    return result_out(res)


@router.post("/hook", response_model=AiResultOut)
async def hook(body: HookIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(db, "hook_sentence", body.model_dump(), actor_user_id=user.id)
    return result_out(res)


@router.post("/triage", response_model=AiResultOut)
async def triage(body: ConversationIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(
        db, "reply_triage", {"conversation_id": body.conversation_id}, actor_user_id=user.id
    )
    return result_out(res)


@router.post("/extract-contacts", response_model=AiResultOut)
async def extract_contacts(body: ExtractContactsIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(db, "contact_extract", body.model_dump(), actor_user_id=user.id)
    return result_out(res)


@router.post("/thread-summary", response_model=AiResultOut)
async def thread_summary(body: ConversationIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(
        db, "thread_summary", {"conversation_id": body.conversation_id}, actor_user_id=user.id
    )
    return result_out(res)


@router.post("/template-variants", response_model=AiResultOut)
async def template_variants(body: TemplateVariantsIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(db, "template_variants", body.model_dump(), actor_user_id=user.id)
    return result_out(res)


@router.post("/objection", response_model=AiResultOut)
async def objection(body: ObjectionIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(db, "objection_answer", body.model_dump(), actor_user_id=user.id)
    return result_out(res)


@router.post("/shift-summary", response_model=AiResultOut)
async def shift_summary(body: ShiftSummaryIn, db: AiDB, user: AiUser) -> AiResultOut:
    shift = db.get(Shift, body.shift_id)
    if shift is None:
        raise AppError("not_found", "الوردية غير موجودة", 404, {"id": body.shift_id})
    if shift.user_id != user.id and user.role != "admin":
        raise forbidden("يمكنك تلخيص ورديتك فقط")
    res = await run_job_ex(db, "shift_summary", {"shift_id": shift.id}, actor_user_id=user.id)
    return result_out(res)


@router.post("/call-notes", response_model=AiResultOut)
async def call_notes(body: CallNotesIn, db: AiDB, user: AiUser) -> AiResultOut:
    res = await run_job_ex(db, "call_note_structure", body.model_dump(), actor_user_id=user.id)
    return result_out(res)


@router.get("/digest", response_model=DigestOut)
async def digest(
    db: AiDB,
    user: AiUser,
    refresh: Annotated[bool, Query(description="ignore today's cached digest")] = False,
) -> DigestOut:
    day = riyadh_today().isoformat()
    job = None if refresh else cached_digest(db, user.id, day)
    if job is not None:
        out = job_result(job)
        return DigestOut(
            day=day,
            digest_md=out.get("digest_md", ""),
            cached=True,
            flags=out.get("flags", []),
            job=AiJobOut.model_validate(job),
        )
    res = await run_job_ex(db, "daily_digest", {"user_id": user.id, "day": day}, actor_user_id=user.id)
    return DigestOut(
        day=day,
        digest_md=res.output["digest_md"],
        cached=False,
        flags=res.flags,
        job=AiJobOut.model_validate(res.job),
    )


@router.get("/jobs", response_model=JobsOut)
def jobs(
    db: AiDB,
    user: AiAdmin,
    kind: str | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 50,
) -> JobsOut:
    return JobsOut(items=list_jobs(db, kind, limit), stats=latency_stats(db))


@router.get("/jobs/{job_id}", response_model=AiJobDetailOut)
def job_detail(job_id: str, db: AiDB, user: AiAdmin) -> AiJobDetailOut:
    job = db.get(AiJob, job_id)
    if job is None:
        raise AppError("not_found", "مهمة الذكاء الاصطناعي غير موجودة", 404, {"id": job_id})
    return AiJobDetailOut.model_validate(job)


@router.get("/status", response_model=StatusOut)
async def status(db: AiDB, user: AiUser) -> StatusOut:
    ai = runtime.ai_settings(db)
    ollama = await keeper.model_status(wait=3.0)
    return StatusOut(
        enabled=bool(ai.get("enabled", True)),
        model=str(ai.get("model")),
        settings=ai,
        ollama=ollama,
        prompt_versions=prompt_versions(),
        latency=latency_stats(db),
        auto_hooks=runtime.hooks_active(),
        keeper=KeeperOut(**keeper.keeper.info()),
    )


# --------------------------------------------------------------------------------------------------------
# Suggestions
# --------------------------------------------------------------------------------------------------------
@router.get("/suggestions", response_model=SuggestionList)
def list_suggestions(
    db: DB,
    user: CurrentUser,
    conversation_id: str | None = None,
    company_id: str | None = None,
    contact_id: str | None = None,
    job_id: str | None = None,
    status: Annotated[list[str] | None, Query(description="pending|accepted|edited|rejected")] = None,
    kind: Annotated[list[str] | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> SuggestionList:
    rows, total = suggestions_service.list_suggestions(
        db,
        conversation_id=conversation_id,
        company_id=company_id,
        contact_id=contact_id,
        job_id=job_id,
        status=split_multi(status),
        kind=split_multi(kind),
        limit=limit,
    )
    return SuggestionList(items=[suggestions_service.to_out(s) for s in rows], total=total)


@router.get("/suggestions/{suggestion_id}", response_model=SuggestionOut)
def get_suggestion(suggestion_id: str, db: DB, user: CurrentUser) -> SuggestionOut:
    s = db.get(AiSuggestion, suggestion_id)
    if s is None:
        raise AppError("not_found", "الاقتراح غير موجود", 404, {"id": suggestion_id})
    return suggestions_service.to_out(s)


@router.post("/suggestions/{suggestion_id}/accept", response_model=DecisionOut)
def accept_suggestion(suggestion_id: str, body: AcceptIn, db: DB, ctx: RequestCtx) -> DecisionOut:
    s, applied, messages = suggestions_service.accept(db, ctx, suggestion_id, body)
    db.commit()
    return DecisionOut(suggestion=suggestions_service.to_out(s), applied=applied, messages_ar=messages)


@router.post("/suggestions/{suggestion_id}/reject", response_model=DecisionOut)
def reject_suggestion(suggestion_id: str, body: RejectIn, db: DB, ctx: RequestCtx) -> DecisionOut:
    s = suggestions_service.reject(db, ctx, suggestion_id, body.reason)
    db.commit()
    return DecisionOut(suggestion=suggestions_service.to_out(s), applied={}, messages_ar=["رُفض الاقتراح"])
