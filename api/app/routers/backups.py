"""Backups (admin): list, create, download, prepare a restore."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import FileResponse

from app.core.deps import DB, AdminCtx, AdminUser
from app.schemas.backups import BackupCreateIn, BackupOut, RestoreIn, RestoreOut
from app.schemas.common import ERROR_RESPONSES
from app.services import attachments, audit, backups

router = APIRouter(prefix="/backups", tags=["backups"], responses=ERROR_RESPONSES)


@router.get("", response_model=list[BackupOut])
def list_backups(user: AdminUser) -> list[BackupOut]:
    return [BackupOut(**b) for b in backups.list_backups()]


@router.post("", response_model=BackupOut, status_code=201)
def create_backup(body: BackupCreateIn, db: DB, ctx: AdminCtx) -> BackupOut:
    """Consistent SQLite copy + attachments + knowledge + gateway auth, zipped with a manifest."""

    result = backups.create(body.reason or "manual", session=db)
    audit.record_ctx(
        db, ctx, "backup.create", "backup", None, None, {"name": result.name, "reason": body.reason}
    )
    db.commit()
    info = next((b for b in backups.list_backups() if b["name"] == result.name), None)
    return (
        BackupOut(**info)
        if info
        else BackupOut(
            name=result.name,
            size=result.path.stat().st_size,
            created_at=result.manifest["created_at"],
            reason=body.reason,
            manifest=result.manifest,
        )
    )


@router.get("/{name}/download", response_class=FileResponse)
def download(name: str, user: AdminUser) -> FileResponse:
    path = backups.get_path(name)
    return FileResponse(
        path,
        media_type="application/zip",
        headers={"Content-Disposition": attachments.content_disposition(name)},
    )


@router.post("/{name}/restore", response_model=RestoreOut)
def restore(name: str, body: RestoreIn, db: DB, ctx: AdminCtx) -> RestoreOut:
    """Takes a safety backup, writes ``data\\crm.restored.sqlite`` and returns the stop/swap/start steps
    (the running API cannot replace its own open database)."""

    result = backups.prepare_restore(name, session=db)
    audit.record_ctx(
        db,
        ctx,
        "backup.restore_prepared",
        "backup",
        None,
        None,
        {"name": name, "safety_backup": result["safety_backup"]},
    )
    db.commit()
    return RestoreOut(**result)
