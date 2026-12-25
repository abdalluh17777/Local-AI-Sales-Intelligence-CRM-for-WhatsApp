"""Media files of WhatsApp messages: inbound files live in the gateway media folder
(``gateway/data/media/<account>/...``), outbound ones in ``data/attachments``. Only those two folders are ever
served or read (``GET /api/messages/{id}/media``, voice-note transcription)."""

from __future__ import annotations

import mimetypes
from pathlib import Path

from app.core.config import get_settings

INLINE_PREFIXES = ("image/", "audio/", "video/")


def media_roots() -> list[Path]:
    settings = get_settings()
    return [Path(p) for p in (settings.gateway_media_dir, settings.attachments_dir) if p is not None]


def confined_path(path: str | None) -> Path | None:
    """The file at ``path`` when it is inside an allowed media folder and exists, else None."""

    if not path:
        return None
    try:
        target = Path(path).resolve()
    except (OSError, ValueError):
        return None
    for root in media_roots():
        try:
            target.relative_to(root.resolve())
        except (OSError, ValueError):
            continue
        return target if target.is_file() else None
    return None


def media_mime(path: Path, declared: str | None) -> str:
    mime = (declared or "").split(";")[0].strip()
    return mime or mimetypes.guess_type(path.name)[0] or "application/octet-stream"


def is_inline(mime: str) -> bool:
    return mime.startswith(INLINE_PREFIXES)
