"""Import wizard: upload + analysis, preview, commit, history."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Annotated, Any, TypeVar

from fastapi import APIRouter, File, UploadFile

from app.core.deps import DB, CurrentUser, Paging, RequestCtx, UnlockedCtx
from app.core.errors import AppError, forbidden
from app.db.session import read_session, write_session
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.imports import AnalysisOut, CommitIn, CommitOut, ImportOut, PreviewIn, PreviewOut
from app.services import backups, imports

T = TypeVar("T")


def _read(fn: Callable[..., T], *args: Any) -> T:
    with read_session() as s:
        return fn(s, *args)


def _write(fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    with write_session() as s:
        return fn(s, *args, **kwargs)


router = APIRouter(prefix="/imports", tags=["imports"], responses=ERROR_RESPONSES)


@router.post(
    "/upload", response_model=AnalysisOut, status_code=201, responses={413: {"description": "too_large"}}
)
def upload(db: DB, ctx: RequestCtx, file: Annotated[UploadFile, File()]) -> AnalysisOut:
    """Store the .xlsx (max 20 MB) and analyse it: sheets, header row, suggested mapping, samples."""

    _, analysis = imports.register_file(db, ctx, file.file, file.filename or "import.xlsx")
    db.commit()
    return analysis


@router.get("", response_model=Page[ImportOut])
def list_imports(db: DB, user: CurrentUser, paging: Paging) -> Page[ImportOut]:
    rows, total = imports.list_imports(db, paging)
    return Page[ImportOut](
        items=[ImportOut.model_validate(r) for r in rows],
        total=total,
        page=paging.page,
        page_size=paging.page_size,
    )


@router.get("/{import_id}", response_model=ImportOut)
def get_import(import_id: str, db: DB, user: CurrentUser) -> ImportOut:
    return ImportOut.model_validate(imports.get_import(db, import_id))


@router.get("/{import_id}/analysis", response_model=AnalysisOut)
def analysis(import_id: str, db: DB, user: CurrentUser) -> AnalysisOut:
    imp = imports.get_import(db, import_id)
    return imports.analysis_for(imp, imports.load_workbook_data(imports.stored_file(imp)))


@router.post("/{import_id}/preview", response_model=PreviewOut)
def preview(import_id: str, body: PreviewIn, db: DB, user: CurrentUser) -> PreviewOut:
    """Validation warnings and duplicate candidates (nothing is written)."""

    return imports.preview(db, import_id, body)


@router.post("/{import_id}/commit", response_model=CommitOut)
async def commit(import_id: str, body: CommitIn, ctx: UnlockedCtx) -> CommitOut:
    """Backup first, then one transaction: companies, «الرقم العام» contacts, tags, FTS, import log.

    The pre-import backup (database + attachments + knowledge + gateway auth) runs *before* the database
    write lock is taken, so webhooks, the dispatcher and other users are not blocked while it zips. Updating
    existing companies (``update_and_append`` strong duplicates, or any «update» decision) is admin-only:
    403 ``forbidden`` for an operator; append-only commits stay open to operators."""

    await asyncio.to_thread(_read, imports.check_committable, import_id)
    if not ctx.is_admin and await asyncio.to_thread(_read, imports.planned_updates, import_id, body):
        raise forbidden("تحديث الشركات الموجودة عبر الاستيراد متاح للمشرف فقط")
    backup = await asyncio.to_thread(backups.create, "pre-import")
    try:
        return await asyncio.to_thread(
            _write,
            imports.commit,
            ctx,
            import_id,
            body,
            backup_path=str(backup.path),
            allow_updates=ctx.is_admin,
        )
    except AppError:
        raise
    except Exception as exc:
        await asyncio.to_thread(_write, imports.mark_failed, import_id, f"{type(exc).__name__}: {exc}")
        raise
