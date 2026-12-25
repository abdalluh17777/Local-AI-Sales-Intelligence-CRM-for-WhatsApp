"""Memory endpoints: ``/api/memory`` (documents, versions, seed reload, bundle preview, ask) and the company
notes convenience routes ``/api/companies/{id}/memory``."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.ai import memory
from app.ai.bundler import DEFAULT_BUDGET, PROFILES, build_bundle
from app.ai.deps import AiDB, AiUser
from app.ai.dto import (
    AiResultOut,
    AskIn,
    BundleOut,
    CompanyNoteIn,
    MemoryDetailOut,
    MemoryIn,
    MemoryList,
    MemoryOut,
    MemoryPatchIn,
    MemoryVersionOut,
    ReloadOut,
)
from app.ai.jobs import run_job_ex
from app.ai.service import result_out
from app.core.config import get_settings
from app.core.deps import DB, AdminCtx, CurrentUser, RequestCtx, split_multi
from app.core.errors import AppError
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.whatsapp import Conversation
from app.schemas.common import ERROR_RESPONSES

router = APIRouter(tags=["memory"], responses=ERROR_RESPONSES)


def _out(doc) -> MemoryOut:  # noqa: ANN001
    return MemoryOut(**memory.to_dict(doc))


@router.get("/memory", response_model=MemoryList)
def list_memory(
    db: DB,
    user: CurrentUser,
    kind: Annotated[
        list[str] | None, Query(description="product|style|faq|objection|playbook|company_note")
    ] = None,
    company_id: str | None = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    include_inactive: bool = False,
) -> MemoryList:
    docs = memory.list_docs(
        db, kind=split_multi(kind), company_id=company_id, q=q, include_inactive=include_inactive
    )
    return MemoryList(items=[_out(d) for d in docs], total=len(docs))


@router.get("/memory/bundle", response_model=BundleOut)
def bundle_preview(
    db: DB,
    user: CurrentUser,
    job: Annotated[str, Query(description="job kind, e.g. reply_triage")] = "reply_triage",
    company_id: str | None = None,
    contact_id: str | None = None,
    conversation_id: str | None = None,
    question: Annotated[str | None, Query(max_length=2000)] = None,
    intent: str | None = None,
    budget: Annotated[int, Query(ge=500, le=12000)] = DEFAULT_BUDGET,
) -> BundleOut:
    """What the model would read for ``job`` (the memory test view)."""

    if job not in PROFILES:
        raise AppError("unknown_job", "مهمة ذكاء اصطناعي غير معروفة", 404, {"kind": job})
    conv = db.get(Conversation, conversation_id) if conversation_id else None
    company = (
        db.get(Company, company_id or (conv.company_id if conv else None) or "")
        if (company_id or conv)
        else None
    )
    contact = (
        db.get(Contact, contact_id or (conv.contact_id if conv else None) or "")
        if (contact_id or conv)
        else None
    )
    b = build_bundle(
        db,
        job,
        company=company,
        contact=contact,
        conversation=conv,
        question=question,
        intent=intent,
        budget_tokens=budget,
    )
    return BundleOut(
        job_kind=job,
        text=b.text,
        messages_text=b.messages_text,
        tokens=b.tokens,
        budget=b.budget,
        wanted_tags=b.wanted_tags,
        manifest=b.manifest,
        dropped=b.dropped,
    )


@router.post("/memory/reload", response_model=ReloadOut)
def reload_memory(db: DB, ctx: AdminCtx) -> ReloadOut:
    """Re-import ``knowledge\\``: unchanged files untouched, changed files -> new version, removed
    -> inactive."""

    root = get_settings().knowledge_dir
    if not root or not root.is_dir():
        raise AppError("knowledge_missing", "مجلد المعرفة غير موجود", 404, {"path": str(root)})
    report = memory.import_knowledge(db, root, actor_user_id=ctx.user_id)
    from app.services import audit

    audit.record_ctx(
        db,
        ctx,
        "memory.reload",
        "memory_document",
        None,
        None,
        {k: (len(v) if isinstance(v, list) else v) for k, v in report.items()},
    )
    db.commit()
    return ReloadOut(**report)


@router.post("/memory/ask", response_model=AiResultOut)
async def ask_memory(body: AskIn, db: AiDB, user: AiUser) -> AiResultOut:
    """The «اسأل الذاكرة» test box: an ``objection_answer`` job."""

    res = await run_job_ex(db, "objection_answer", body.model_dump(), actor_user_id=user.id)
    return result_out(res)


@router.post("/memory", response_model=MemoryOut, status_code=201)
def create_memory(body: MemoryIn, db: DB, ctx: RequestCtx) -> MemoryOut:
    doc = memory.create_doc(db, ctx, body.model_dump())
    db.commit()
    return _out(doc)


@router.get("/memory/{doc_id}", response_model=MemoryDetailOut)
def get_memory(doc_id: str, db: DB, user: CurrentUser) -> MemoryDetailOut:
    doc = memory.get_doc(db, doc_id)
    versions = memory.versions_of(db, doc)
    return MemoryDetailOut(
        **memory.to_dict(doc),
        versions=[
            MemoryVersionOut(
                id=v.id,
                version=v.version,
                is_active=v.is_active,
                title=v.title,
                created_at=v.created_at,
                created_by=v.created_by,
            )
            for v in versions
        ],
    )


@router.patch("/memory/{doc_id}", response_model=MemoryOut)
def update_memory(doc_id: str, body: MemoryPatchIn, db: DB, ctx: RequestCtx) -> MemoryOut:
    doc = memory.update_doc(db, ctx, doc_id, body.model_dump(exclude_unset=True))
    db.commit()
    return _out(doc)


@router.delete("/memory/{doc_id}", response_model=MemoryOut)
def delete_memory(doc_id: str, db: DB, ctx: AdminCtx) -> MemoryOut:
    """Admin only: deactivates every version of a document the model relies on."""

    doc = memory.deactivate_doc(db, ctx, doc_id)
    db.commit()
    return _out(doc)


@router.get("/companies/{company_id}/memory", response_model=MemoryList)
def company_notes(company_id: str, db: DB, user: CurrentUser) -> MemoryList:
    if db.get(Company, company_id) is None:
        raise AppError("not_found", "الشركة غير موجودة", 404, {"id": company_id})
    docs = memory.list_docs(db, kind=["company_note"], company_id=company_id)
    return MemoryList(items=[_out(d) for d in docs], total=len(docs))


@router.post("/companies/{company_id}/memory", response_model=MemoryOut, status_code=201)
def add_company_note(company_id: str, body: CompanyNoteIn, db: DB, ctx: RequestCtx) -> MemoryOut:
    if db.get(Company, company_id) is None:
        raise AppError("not_found", "الشركة غير موجودة", 404, {"id": company_id})
    doc = memory.create_doc(db, ctx, {**body.model_dump(), "kind": "company_note", "company_id": company_id})
    db.commit()
    return _out(doc)
