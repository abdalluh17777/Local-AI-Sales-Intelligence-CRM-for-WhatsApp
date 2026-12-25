"""Attachments: files stored outside the web root under ``data\\attachments\\<entity_type>\\<ulid>_<name>``.

``stored_path`` is relative to ``settings.attachments_dir`` (forward slashes), so a restored backup works on
another drive letter. Allow-list of extensions, 25 MB cap, SHA-256 recorded.
"""

from __future__ import annotations

import hashlib
import mimetypes
import os
import re
import unicodedata
from pathlib import Path
from typing import BinaryIO
from urllib.parse import quote

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.ids import new_id
from app.core.ws import hub
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.deals import Deal
from app.models.timeline import Attachment
from app.schemas.timeline import AttachmentOut
from app.services import activities, audit
from app.services.common import get_or_404

MAX_BYTES = 25 * 1024 * 1024
CHUNK = 1024 * 1024
ALLOWED_EXTENSIONS = {
    "pdf": "application/pdf",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "csv": "text/csv",
    "txt": "text/plain",
    "mp3": "audio/mpeg",
    "ogg": "audio/ogg",
    "oga": "audio/ogg",
    "opus": "audio/ogg",
    "m4a": "audio/mp4",
    "wav": "audio/wav",
    "webm": "audio/webm",
    "mp4": "video/mp4",
}
ENTITY_MODELS = {"company": Company, "contact": Contact, "deal": Deal}
ATTACHMENT_FIELDS = ("entity_type", "entity_id", "file_name", "mime", "size", "sha256", "stored_path")
_UNSAFE = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]+')


def root() -> Path:
    return Path(get_settings().attachments_dir)


def safe_name(name: str | None, max_len: int = 120) -> str:
    """Basename only, no reserved/control characters, Arabic kept, extension kept, bounded length."""

    raw = unicodedata.normalize("NFKC", str(name or "")).replace("\\", "/").split("/")[-1]
    raw = _UNSAFE.sub("_", raw)
    raw = re.sub(r"\s+", "_", raw.strip()).strip("._ ") or "file"
    stem, dot, ext = raw.rpartition(".")
    if not dot:
        stem, ext = raw, ""
    ext = ext.lower()[:10]
    stem = stem[: max(1, max_len - len(ext) - 1)].rstrip("._ ") or "file"
    if stem.upper() in {"CON", "PRN", "AUX", "NUL"} or re.fullmatch(r"(?i)(COM|LPT)\d", stem):
        stem = f"_{stem}"
    return f"{stem}.{ext}" if ext else stem


def extension(name: str) -> str:
    return name.rpartition(".")[2].lower() if "." in name else ""


def content_disposition(file_name: str, inline: bool = False) -> str:
    """``attachment; filename="ascii"; filename*=UTF-8''...`` (RFC 6266 / RFC 5987)."""

    fallback = "".join(ch if 32 <= ord(ch) < 127 and ch not in '"\\;' else "_" for ch in file_name)
    ext = extension(file_name)
    stem = fallback.rpartition(".")[0] if ext else fallback
    if not re.search(r"[A-Za-z0-9]", stem):
        fallback = f"file.{ext}" if ext and ext.isascii() else "file"
    kind = "inline" if inline else "attachment"
    return f"{kind}; filename=\"{fallback}\"; filename*=UTF-8''{quote(file_name, safe='')}"


def resolve_path(att: Attachment) -> Path:
    base = root().resolve()
    path = (base / att.stored_path).resolve()
    try:
        path.relative_to(base)
    except ValueError as exc:
        raise AppError("not_found", "الملف غير موجود", 404) from exc
    return path


def remove_file(att: Attachment) -> None:
    try:
        resolve_path(att).unlink(missing_ok=True)
    except (OSError, AppError):
        pass


def to_out(att: Attachment) -> AttachmentOut:
    out = AttachmentOut.model_validate(att)
    out.download_url = f"/api/attachments/{att.id}/download"
    return out


def check_entity(session: Session, entity_type: str, entity_id: str) -> Company | Contact | Deal:
    model = ENTITY_MODELS.get(entity_type)
    if model is None:
        raise AppError("invalid_entity_type", "نوع السجل غير مدعوم", 422, {"allowed": sorted(ENTITY_MODELS)})
    entity = session.get(model, entity_id)
    if entity is None:
        raise AppError("invalid_entity", "السجل المرتبط غير موجود", 422, {"entity_id": entity_id})
    return entity


def _timeline_refs(entity_type: str, entity: Company | Contact | Deal) -> dict[str, str | None]:
    if isinstance(entity, Company):
        return {"company_id": entity.id, "contact_id": None, "deal_id": None}
    if isinstance(entity, Contact):
        return {"company_id": entity.company_id, "contact_id": entity.id, "deal_id": None}
    return {"company_id": entity.company_id, "contact_id": entity.primary_contact_id, "deal_id": entity.id}


def _record(
    session: Session,
    ctx: Ctx | None,
    entity_type: str,
    entity: Company | Contact | Deal,
    att: Attachment,
    summary: str | None = None,
) -> None:
    audit.record_ctx(
        session,
        ctx,
        "attachment.create",
        entity_type,
        entity.id,
        None,
        audit.snapshot(att, ATTACHMENT_FIELDS),
    )
    activities.log(
        session,
        kind="attachment_added",
        actor_user_id=ctx.user_id if ctx else None,
        summary=summary or f"إرفاق ملف: {att.file_name}",
        payload={"attachment_id": att.id, "file_name": att.file_name, "size": att.size, "mime": att.mime},
        ref_table="attachments",
        ref_id=att.id,
        **_timeline_refs(entity_type, entity),
    )
    hub.publish_after_commit(
        session, "attachment.created", {"id": att.id, "entity_type": entity_type, "entity_id": entity.id}
    )


def store_stream(
    session: Session,
    ctx: Ctx,
    entity_type: str,
    entity_id: str,
    stream: BinaryIO,
    file_name: str | None,
    declared_mime: str | None = None,
) -> Attachment:
    entity = check_entity(session, entity_type, entity_id)
    clean = safe_name(file_name)
    ext = extension(clean)
    if ext not in ALLOWED_EXTENSIONS:
        raise AppError(
            "file_type_not_allowed",
            "نوع الملف غير مسموح",
            422,
            {"extension": ext, "allowed": sorted(ALLOWED_EXTENSIONS)},
        )
    att_id = new_id()
    rel = f"{entity_type}/{att_id}_{clean}"
    target = root() / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{att_id}.part")
    digest = hashlib.sha256()
    size = 0
    try:
        with open(tmp, "wb") as fh:
            while True:
                chunk = stream.read(CHUNK)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_BYTES:
                    raise AppError(
                        "too_large", "حجم الملف أكبر من 25 ميجابايت", 413, {"max_bytes": MAX_BYTES}
                    )
                digest.update(chunk)
                fh.write(chunk)
        if size == 0:
            raise AppError("empty_file", "الملف فارغ", 422)
        os.replace(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)
    mime = ALLOWED_EXTENSIONS.get(ext) or declared_mime or mimetypes.guess_type(clean)[0]
    att = Attachment(
        id=att_id,
        entity_type=entity_type,
        entity_id=entity.id,
        file_name=clean,
        mime=mime,
        size=size,
        sha256=digest.hexdigest(),
        stored_path=rel,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(att)
    session.flush()
    _record(session, ctx, entity_type, entity, att)
    return att


def register_existing(
    session: Session,
    ctx: Ctx | None,
    entity_type: str,
    entity_id: str,
    rel_path: str,
    file_name: str,
    mime: str,
    summary: str | None = None,
) -> Attachment:
    """Create (or refresh) the attachment row of a file already written under the attachments root."""

    entity = check_entity(session, entity_type, entity_id)
    path = root() / rel_path
    data = path.read_bytes()
    att = session.scalar(
        select(Attachment).where(
            Attachment.entity_type == entity_type,
            Attachment.entity_id == entity.id,
            Attachment.stored_path == rel_path,
        )
    )
    if att is None:
        att = Attachment(
            entity_type=entity_type,
            entity_id=entity.id,
            file_name=file_name,
            mime=mime,
            stored_path=rel_path,
            created_by=ctx.user_id if ctx else None,
        )
        session.add(att)
    att.size = len(data)
    att.sha256 = hashlib.sha256(data).hexdigest()
    att.updated_by = ctx.user_id if ctx else None
    session.flush()
    _record(session, ctx, entity_type, entity, att, summary)
    return att


def list_for(session: Session, entity_type: str, entity_id: str) -> list[Attachment]:
    return list(
        session.scalars(
            select(Attachment)
            .where(Attachment.entity_type == entity_type, Attachment.entity_id == entity_id)
            .order_by(Attachment.created_at.desc(), Attachment.id.desc())
        )
    )


def get(session: Session, attachment_id: str) -> Attachment:
    return get_or_404(session, Attachment, attachment_id, "المرفق")


def delete(session: Session, ctx: Ctx, attachment_id: str) -> None:
    att = get(session, attachment_id)
    audit.record_ctx(
        session,
        ctx,
        "attachment.delete",
        att.entity_type,
        att.entity_id,
        audit.snapshot(att, ATTACHMENT_FIELDS),
        None,
    )
    remove_file(att)
    session.delete(att)
    hub.publish_after_commit(
        session,
        "attachment.deleted",
        {"id": att.id, "entity_type": att.entity_type, "entity_id": att.entity_id},
    )
