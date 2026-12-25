"""Voice endpoints (``/api/voice``): transcribe an audio file; turn a call memo into a ``call_note``
suggestion.

Both routes are ``async`` and authenticate without the request-wide write lock (``WaUser`` / ``WaCtx``, API
tokens accepted): the GPU work happens in a worker thread and the memo's rows are written in one short
transaction at the end.
"""

from __future__ import annotations

import asyncio
import io
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, UploadFile
from pydantic import BaseModel, Field

from app.ai.dto import SuggestionOut
from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.time import now_utc, to_riyadh
from app.core.ws import hub
from app.db.session import read_session
from app.models.ai import AiSuggestion
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.deals import Deal
from app.schemas.common import ERROR_RESPONSES
from app.services import attachments, audit
from app.voice import engine
from app.wa.db import WaCtx, WaUser, run_write

router = APIRouter(prefix="/voice", tags=["voice"], responses=ERROR_RESPONSES)

MAX_BYTES = 25 * 1024 * 1024
AUDIO_EXTENSIONS = {
    "ogg": "audio/ogg",
    "oga": "audio/ogg",
    "opus": "audio/ogg",
    "m4a": "audio/mp4",
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "webm": "audio/webm",
}
MIME_EXTENSIONS = {
    "audio/ogg": "ogg",
    "audio/opus": "ogg",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/m4a": "m4a",
    "audio/aac": "m4a",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/wave": "wav",
    "audio/webm": "webm",
    "video/webm": "webm",
}


class SegmentOut(BaseModel):
    start: float
    end: float
    text: str


class TranscribeOut(BaseModel):
    text: str
    language: str | None
    duration_s: float
    segments: list[SegmentOut] = Field(default_factory=list)
    elapsed_ms: int | None = None


class VoiceStatusOut(BaseModel):
    status: str
    installed: bool
    model: str
    model_present: bool
    loaded: bool
    device: str | None
    compute_type: str | None = None
    load_seconds: float | None = None
    error: str | None = None


def _extension(upload: UploadFile) -> str:
    name = (upload.filename or "").lower()
    ext = name.rpartition(".")[2] if "." in name else ""
    if ext in AUDIO_EXTENSIONS:
        return ext
    mime = (upload.content_type or "").split(";")[0].strip().lower()
    if mime in MIME_EXTENSIONS:
        return MIME_EXTENSIONS[mime]
    raise AppError(
        "unsupported_audio",
        "نوع الملف الصوتي غير مدعوم (ogg/opus، m4a، mp3، wav، webm)",
        415,
        {
            "file_name": upload.filename,
            "content_type": upload.content_type,
            "allowed": sorted(AUDIO_EXTENSIONS),
        },
    )


async def _read(upload: UploadFile) -> tuple[bytes, str]:
    ext = _extension(upload)
    data = await upload.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise AppError("too_large", "حجم الملف الصوتي أكبر من 25 ميجابايت", 413, {"max_bytes": MAX_BYTES})
    if not data:
        raise AppError("empty_file", "الملف فارغ", 422)
    return data, ext


def _language(value: str | None) -> str | None:
    value = (value or "").strip().lower() or None
    if value not in (None, "auto", *engine.LANGUAGES):
        raise AppError("invalid_language", "اللغة يجب أن تكون ar أو en أو auto", 422, {"language": value})
    return None if value in (None, "auto") else value


@router.get("/status", response_model=VoiceStatusOut)
def voice_status(user: WaUser) -> dict[str, Any]:
    """Whisper: installed, model present, loaded, device (also the ``whisper`` component of ``/health``)."""

    return engine.get_transcriber().status()


@router.post("/transcribe", response_model=TranscribeOut, responses={413: {"description": "too_large"}})
async def transcribe(
    user: WaUser,
    file: Annotated[UploadFile, File(description="ogg/opus, m4a, mp3, wav or webm; at most 25 MB")],
    language: Annotated[str | None, Form(description="ar | en | auto (default: Arabic, detected)")] = None,
) -> dict[str, Any]:
    """Speech to text on the GPU; nothing is stored. 503 ``voice_unavailable`` without CUDA (never CPU)."""

    data, _ = await _read(file)
    return await asyncio.to_thread(engine.transcribe, data, _language(language))


def _check_refs(company_id: str, contact_id: str | None, deal_id: str | None) -> dict[str, Any]:
    with read_session() as s:
        company = s.get(Company, company_id)
        if company is None:
            raise AppError("not_found", "الشركة غير موجودة", 404, {"company_id": company_id})
        if contact_id:
            contact = s.get(Contact, contact_id)
            if contact is None:
                raise AppError("invalid_contact", "جهة الاتصال غير موجودة", 422, {"contact_id": contact_id})
            if contact.company_id not in (None, company.id):
                raise AppError("contact_company_mismatch", "جهة الاتصال تتبع شركة أخرى", 422)
        if deal_id:
            deal = s.get(Deal, deal_id)
            if deal is None or deal.company_id != company.id:
                raise AppError("invalid_deal", "الصفقة غير موجودة لهذه الشركة", 422, {"deal_id": deal_id})
        return {"company_name": company.name}


def _save_memo(
    session: Any,
    ctx: Ctx,
    *,
    company_id: str,
    contact_id: str | None,
    deal_id: str | None,
    data: bytes,
    ext: str,
    transcript: dict[str, Any],
    job_id: str,
    output: dict[str, Any],
    flags: list[str],
) -> AiSuggestion:
    stamp = to_riyadh(now_utc()).strftime("%Y-%m-%d_%H-%M")
    entity_type, entity_id = ("deal", deal_id) if deal_id else ("company", company_id)
    att = attachments.store_stream(
        session,
        ctx,
        entity_type,
        entity_id,
        io.BytesIO(data),
        f"مذكرة_صوتية_{stamp}.{ext}",
        AUDIO_EXTENSIONS.get(ext),
    )
    summary = output.get("summary") or ""
    payload = {
        "source": "voice_memo",
        "transcript": transcript.get("text") or "",
        "language": transcript.get("language"),
        "duration_s": transcript.get("duration_s"),
        "text": summary,
        "summary": summary,
        "interaction": output.get("interaction") or {},
        "deal_id": deal_id,
        "attachment_id": att.id,
        "flags": flags,
    }
    s = AiSuggestion(
        job_id=job_id,
        kind="call_note",
        company_id=company_id,
        contact_id=contact_id,
        payload_json=payload,
        decision="pending",
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(s)
    session.flush()
    audit.record_ctx(
        session,
        ctx,
        "voice.memo",
        "ai_suggestion",
        s.id,
        None,
        {"company_id": company_id, "contact_id": contact_id, "deal_id": deal_id, "attachment_id": att.id},
    )
    hub.publish_after_commit(
        session,
        "ai.suggestion",
        {"company_id": company_id, "contact_id": contact_id, "job_id": job_id, "suggestion_ids": [s.id]},
    )
    return s


@router.post(
    "/memo", response_model=SuggestionOut, status_code=201, responses={413: {"description": "too_large"}}
)
async def memo(
    ctx: WaCtx,
    file: Annotated[UploadFile, File(description="the recorded call memo (ogg/opus, m4a, mp3, wav, webm)")],
    company_id: Annotated[str, Form()],
    contact_id: Annotated[str | None, Form()] = None,
    deal_id: Annotated[str | None, Form()] = None,
    language: Annotated[str | None, Form()] = None,
) -> SuggestionOut:
    """Transcribe the memo, structure it with ``call_note_structure`` and return a pending ``call_note``
    suggestion (payload: transcript + the structured note). The audio is kept as an attachment of the deal
    (when given) or the company. Accepting the suggestion logs a call activity (+ the next-action task and
    the named contacts)."""

    from app.ai.jobs import run_job_ex
    from app.ai.suggestions import to_out

    contact_id = contact_id or None
    deal_id = deal_id or None
    data, ext = await _read(file)
    await asyncio.to_thread(_check_refs, company_id, contact_id, deal_id)
    transcript = await asyncio.to_thread(engine.transcribe, data, _language(language))
    if len((transcript.get("text") or "").strip()) < 5:
        raise AppError(
            "empty_transcript",
            "لم يُتعرّف على كلام واضح في التسجيل",
            422,
            {"duration_s": transcript.get("duration_s")},
        )

    with read_session() as s:
        res = await run_job_ex(
            s,
            "call_note_structure",
            {"transcript": transcript["text"], "company_id": company_id, "contact_id": contact_id},
            actor_user_id=ctx.user_id,
            persist="now",
            suggest=False,
        )
    suggestion = await run_write(
        lambda session: _save_memo(
            session,
            ctx,
            company_id=company_id,
            contact_id=contact_id,
            deal_id=deal_id,
            data=data,
            ext=ext,
            transcript=transcript,
            job_id=res.job.id,
            output=res.output,
            flags=list(res.flags),
        )
    )
    return to_out(suggestion)
