"""``GET /api/messages/{id}/media``: the file of a WhatsApp message (inbound: gateway media folder, outbound:
attachments). The path is confined to those folders; images, audio and video are served inline."""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse

from app.core.deps import DB, CurrentUser
from app.core.errors import AppError
from app.models.whatsapp import Message
from app.schemas.common import ERROR_RESPONSES
from app.services.attachments import content_disposition
from app.wa.media import confined_path, is_inline, media_mime

router = APIRouter(tags=["inbox"], responses=ERROR_RESPONSES)


@router.get(
    "/messages/{message_id}/media",
    response_class=FileResponse,
    responses={200: {"content": {"application/octet-stream": {}}, "description": "the media file"}},
)
def message_media(message_id: str, db: DB, user: CurrentUser) -> FileResponse:
    m = db.get(Message, message_id)
    if m is None:
        raise AppError("not_found", "الرسالة غير موجودة", 404, {"id": message_id})
    if not m.media_path:
        raise AppError("no_media", "لا يوجد ملف مرفق بهذه الرسالة", 404, {"id": message_id})
    path = confined_path(m.media_path)
    if path is None:
        raise AppError("file_missing", "الملف غير موجود على القرص", 404, {"id": message_id})
    mime = media_mime(path, m.media_mime)
    raw = m.raw_json or {}
    media = raw.get("media") if isinstance(raw.get("media"), dict) else {}
    name = str(media.get("file_name") or Path(path).name)
    return FileResponse(
        path,
        media_type=mime,
        headers={
            "Content-Disposition": content_disposition(name, inline=is_inline(mime)),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=3600",
        },
    )
