"""Attachments: multipart upload (allow-list, 25 MB), metadata, download, delete."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import FileResponse, Response

from app.core.deps import DB, CurrentUser, RequestCtx
from app.core.errors import AppError
from app.models.enums import EntityType
from app.schemas.common import ERROR_RESPONSES
from app.schemas.timeline import AttachmentOut
from app.services import attachments

router = APIRouter(prefix="/attachments", tags=["timeline"], responses=ERROR_RESPONSES)


@router.get("", response_model=list[AttachmentOut])
def list_attachments(
    entity_type: EntityType, entity_id: str, db: DB, user: CurrentUser
) -> list[AttachmentOut]:
    return [attachments.to_out(a) for a in attachments.list_for(db, str(entity_type), entity_id)]


@router.post("", response_model=AttachmentOut, status_code=201, responses={413: {"description": "too_large"}})
def upload(
    db: DB,
    ctx: RequestCtx,
    entity_type: Annotated[EntityType, Form()],
    entity_id: Annotated[str, Form()],
    file: Annotated[UploadFile, File()],
) -> AttachmentOut:
    """Allowed: pdf png jpg jpeg webp xlsx docx csv txt mp3 ogg oga opus m4a wav webm mp4; max 25 MB."""

    att = attachments.store_stream(
        db, ctx, str(entity_type), entity_id, file.file, file.filename, file.content_type
    )
    db.commit()
    return attachments.to_out(att)


@router.get("/{attachment_id}", response_model=AttachmentOut)
def get_attachment(attachment_id: str, db: DB, user: CurrentUser) -> AttachmentOut:
    return attachments.to_out(attachments.get(db, attachment_id))


@router.get("/{attachment_id}/download", response_class=FileResponse)
def download(attachment_id: str, db: DB, user: CurrentUser) -> FileResponse:
    att = attachments.get(db, attachment_id)
    path = attachments.resolve_path(att)
    if not path.is_file():
        raise AppError("file_missing", "الملف غير موجود على القرص", 404, {"id": att.id})
    return FileResponse(
        path,
        media_type=att.mime or "application/octet-stream",
        headers={
            "Content-Disposition": attachments.content_disposition(att.file_name),
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete("/{attachment_id}", status_code=204, response_class=Response)
def delete_attachment(attachment_id: str, db: DB, ctx: RequestCtx) -> Response:
    attachments.delete(db, ctx, attachment_id)
    db.commit()
    return Response(status_code=204)
