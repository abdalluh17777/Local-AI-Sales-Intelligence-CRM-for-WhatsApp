"""Inbound WhatsApp voice notes: transcribe in the background, store the text, re-index, re-triage.

Registered with ``app.wa.hooks.register_inbound_hook``. The hook itself only looks at the message (media kind
``audio`` with a file from the gateway media folder) and schedules a task; it never raises and never waits.
The task waits until the webhook's write transaction is committed, transcribes on the GPU in a worker thread,
then in a short write transaction stores ``messages.raw_json.transcript`` (+ ``transcript_language``,
``transcript_at``, or ``transcript_error``), re-indexes the message for search (FTS gets the transcript
appended), publishes ``inbox.message`` with ``updated: true`` and asks the AI package to triage the message
(``app.ai.hooks.schedule_triage``), so the triage reads the transcript as the message text.
"""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.core.time import now_utc
from app.core.ws import hub
from app.db import fts
from app.db.session import write_lock, write_session
from app.models.whatsapp import Conversation, Message
from app.voice import engine, runtime
from app.wa.media import confined_path

log = logging.getLogger("app.voice.inbound")

WRITER_WAIT_SECONDS = 15.0
MAX_BYTES = 25 * 1024 * 1024

_main_loop: asyncio.AbstractEventLoop | None = None
_tasks: set[asyncio.Task[Any]] = set()


def is_voice_note(message: Message) -> bool:
    raw = message.raw_json or {}
    media = raw.get("media") if isinstance(raw.get("media"), dict) else {}
    mime = (message.media_mime or media.get("mime") or "").lower()
    kind = media.get("kind")
    return message.direction == "inbound" and (kind == "audio" or (not kind and mime.startswith("audio/")))


def awaiting_transcript(message: Message) -> bool:
    """True when this message's text will come from the transcriber (the triage should wait for it)."""

    raw = message.raw_json or {}
    return (
        runtime.hooks_active()
        and is_voice_note(message)
        and bool(message.media_path)
        and not (message.body or "").strip()
        and "transcript" not in raw
        and engine.installed()
    )


def media_file(path: str | None) -> Path | None:
    """The file of a message, only when it is inside the gateway media folder or the attachments folder."""

    return confined_path(path)


async def on_inbound(session: Session, conversation: Conversation, message: Message) -> None:
    """The inbound hook: schedule the transcription of a voice note (never raises, never blocks)."""

    try:
        if not awaiting_transcript(message):
            return
        _spawn(_transcribe_later(conversation.id, message.id))
    except Exception:  # noqa: BLE001
        log.exception("voice hook failed for message %s", getattr(message, "id", None))


def _spawn(coro: Any) -> None:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    target = _main_loop if _main_loop is not None and not _main_loop.is_closed() else loop
    if target is None:
        coro.close()
        return
    if loop is target:
        task = target.create_task(coro)
        _tasks.add(task)
        task.add_done_callback(_tasks.discard)
    else:
        asyncio.run_coroutine_threadsafe(coro, target)


def _wait_for_writer() -> None:
    if write_lock.acquire(timeout=WRITER_WAIT_SECONDS):
        write_lock.release()


def _read_audio(message_id: str) -> tuple[bytes | None, str | None]:
    from app.db.session import read_session

    with read_session() as s:
        m = s.get(Message, message_id)
        if m is None:
            return None, "message_gone"
        path = media_file(m.media_path)
        if path is None:
            return None, "file_missing"
        if path.stat().st_size > MAX_BYTES:
            return None, "too_large"
        return path.read_bytes(), None


def _store(message_id: str, result: dict[str, Any] | None, error: str | None) -> dict[str, Any] | None:
    with write_session() as s:
        m = s.get(Message, message_id)
        if m is None:
            return None
        raw = dict(m.raw_json or {})
        if result is not None:
            raw["transcript"] = result.get("text") or ""
            raw["transcript_language"] = result.get("language")
            raw["transcript_duration_s"] = result.get("duration_s")
            raw.pop("transcript_error", None)
        else:
            raw["transcript_error"] = error or "failed"
        raw["transcript_at"] = now_utc().isoformat()
        m.raw_json = raw
        s.flush()
        fts.index_message(s, m)
        conv = s.get(Conversation, m.conversation_id)
        payload = {
            "conversation_id": m.conversation_id,
            "message_id": m.id,
            "direction": m.direction,
            "updated": True,
            "transcript": raw.get("transcript"),
            "transcript_error": raw.get("transcript_error"),
            "state": conv.state if conv else None,
            "unread_count": conv.unread_count if conv else None,
            "company_id": conv.company_id if conv else None,
            "contact_id": conv.contact_id if conv else None,
        }
        hub.publish_after_commit(s, "inbox.message", payload)
        return payload


async def transcribe_message(message_id: str) -> dict[str, Any] | None:
    """Transcribe one stored voice note now (also used by tests); returns the WS payload or None."""

    data, error = await asyncio.to_thread(_read_audio, message_id)
    result = None
    if data is not None:
        try:
            result = await asyncio.to_thread(engine.transcribe, data, None)
        except AppError as exc:
            error = exc.code
        except Exception as exc:  # noqa: BLE001
            log.exception("transcription of message %s failed", message_id)
            error = type(exc).__name__
    return await asyncio.to_thread(_store, message_id, result, error)


async def _transcribe_later(conversation_id: str, message_id: str) -> None:
    try:
        await asyncio.to_thread(_wait_for_writer)
        await transcribe_message(message_id)
    except Exception:  # noqa: BLE001 - a hook task must never break the WhatsApp package
        log.exception("voice note %s: transcription task failed", message_id)
    finally:
        try:
            from app.ai import hooks as ai_hooks

            ai_hooks.schedule_triage(conversation_id, message_id)
        except Exception:  # noqa: BLE001 - no AI package: nothing to do
            log.debug("AI triage not scheduled for %s", message_id, exc_info=True)


async def drain() -> None:
    while _tasks:
        await asyncio.gather(*list(_tasks), return_exceptions=True)
        await asyncio.sleep(0)  # finished tasks leave the set in a callback: let it run


def bind_loop(loop: asyncio.AbstractEventLoop | None) -> None:
    global _main_loop
    _main_loop = loop


async def cancel_all() -> None:
    for task in list(_tasks):
        task.cancel()
    await asyncio.gather(*list(_tasks), return_exceptions=True)
    _tasks.clear()
