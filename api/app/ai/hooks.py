"""Hooks the WhatsApp/campaign package (``app.wa``) calls, registered at startup when it exists.

* ``triage_inbound(session, conversation, message)``: after an inbound customer message, schedules a
  background ``reply_triage`` (debounced per conversation) and returns at once. Results: suggestions, the
  conversation's ``ai_intent_latest``, a WS ``ai.suggestion`` event and a «اقتراحات جاهزة» notification.
  Opt-out intents are only flagged; blocklisting is the WhatsApp package's job.
* ``hook_sentence_detail(session, company, contact, context)`` (the registered writer): the ``{{ai_hook}}``
  sentence for a campaign recipient with its job id and flags, cached per (company, contact, day). A sentence
  with a hard flag, ``uncited``, ``unsupported_number:*``, too long, a question or not Arabic is dropped
  (``sentence = None``, ``dropped = True``): the campaign renders without it and shows the yellow reason
  ``ai_hook_dropped``. ``write_hook_sentence`` returns the usable sentence only. Never raises.
* ``proofread_text(session, text, placeholders)``: ``{"corrected_text", "changes", "tone_flags", ...}`` or
  ``None``; placeholders are guaranteed to survive (otherwise the original text comes back, flagged).

Hooks never hold the database write lock while the model works: inbound triage runs in its own task, the other
two write their ``ai_jobs`` row in the background once the caller's transaction is done.
"""

from __future__ import annotations

import asyncio
import logging
from collections import OrderedDict
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai import policy, runtime
from app.ai.jobs import run_job_ex
from app.ai.jobs.runner import drain_background, job_result
from app.core import plugins
from app.core.time import riyadh_today
from app.db.session import read_session, write_lock
from app.models.ai import AiJob
from app.models.whatsapp import Conversation, Message

log = logging.getLogger("app.ai.hooks")

TRIAGE_DEBOUNCE_SECONDS = 4.0  # a customer often sends 2-3 messages in a row: triage once, after the last
WRITER_WAIT_SECONDS = 15.0

_main_loop: asyncio.AbstractEventLoop | None = None
_tasks: set[asyncio.Task[Any]] = set()
_latest_message: dict[str, str] = {}
_seen_messages: OrderedDict[str, None] = OrderedDict()
_hook_cache: dict[tuple[str, str | None, str], dict[str, Any]] = {}
registered: dict[str, bool] = {}


def _remember(message_id: str) -> bool:
    """True the first time a message id is seen (the hook may be registered or called twice)."""

    if message_id in _seen_messages:
        return False
    _seen_messages[message_id] = None
    while len(_seen_messages) > 2000:
        _seen_messages.popitem(last=False)
    return True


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


async def drain() -> None:
    """Wait until every scheduled hook task and deferred write has finished (tests, shutdown)."""

    while _tasks:
        await asyncio.gather(*list(_tasks), return_exceptions=True)
        await asyncio.sleep(0)  # finished tasks leave the set in a callback: let it run
    await drain_background()


def _wait_for_writer() -> None:
    """Block until the request that called the hook has released the write lock (its rows are committed)."""

    if write_lock.acquire(timeout=WRITER_WAIT_SECONDS):
        write_lock.release()


# --------------------------------------------------------------------------------------------------------
# Inbound triage
# --------------------------------------------------------------------------------------------------------
async def triage_inbound(session: Session, conversation: Conversation, message: Message) -> None:
    if getattr(message, "direction", None) != "inbound" or getattr(message, "sent_by_user_id", None):
        return
    if not runtime.hooks_active():
        return
    if _voice_pending(message):
        return  # a voice note: app.voice transcribes it first, then calls schedule_triage()
    if not message.id or not _remember(message.id):
        return
    _latest_message[conversation.id] = message.id
    _spawn(_triage_later(conversation.id, message.id))


def _voice_pending(message: Message) -> bool:
    try:
        from app.voice.inbound import awaiting_transcript
    except Exception:  # noqa: BLE001 - no voice package
        return False
    try:
        return awaiting_transcript(message)
    except Exception:  # noqa: BLE001
        return False


def schedule_triage(conversation_id: str, message_id: str) -> bool:
    """Triage ``message_id`` now that its text is known (used by ``app.voice`` after a voice note was
    transcribed). Same debounce and once-per-message rule as the inbound hook; never raises."""

    try:
        if not runtime.hooks_active() or not _remember(message_id):
            return False
        _latest_message[conversation_id] = message_id
        _spawn(_triage_later(conversation_id, message_id))
        return True
    except Exception:  # noqa: BLE001
        log.exception("could not schedule the triage of %s", message_id)
        return False


async def _triage_later(conversation_id: str, message_id: str) -> None:
    try:
        await asyncio.to_thread(_wait_for_writer)
        if TRIAGE_DEBOUNCE_SECONDS > 0:
            await asyncio.sleep(TRIAGE_DEBOUNCE_SECONDS)
        if _latest_message.get(conversation_id) != message_id:
            return  # a newer message arrived: its own task will triage the whole thread
        await run_triage(conversation_id, message_id, notify=True)
    except Exception:  # noqa: BLE001 - a hook must never break the WhatsApp package
        log.exception("automatic triage of conversation %s failed", conversation_id)
    finally:
        if _latest_message.get(conversation_id) == message_id:
            _latest_message.pop(conversation_id, None)


async def run_triage(conversation_id: str, message_id: str | None = None, *, notify: bool = True) -> Any:
    """Run ``reply_triage`` for a conversation with sessions of its own (used by the inbound hook)."""

    with read_session() as s:
        ai = runtime.ai_settings(s)
        if not ai.get("enabled", True):
            return None
        conv = s.get(Conversation, conversation_id)
        if conv is None or conv.state == "opted_out":
            return None
        return await run_job_ex(
            s,
            "reply_triage",
            {"conversation_id": conversation_id, "message_id": message_id, "notify": notify},
            actor_user_id=None,
            persist="now",
        )


# --------------------------------------------------------------------------------------------------------
# Campaign hook sentence
# --------------------------------------------------------------------------------------------------------
def cached_hook(session: Session, company_id: str, contact_id: str | None, day: str) -> AiJob | None:
    from sqlalchemy import func

    stmt = select(AiJob).where(
        AiJob.kind == "hook_sentence",
        AiJob.status == "done",
        func.json_extract(AiJob.input_ref_json, "$.refs.company_id") == company_id,
        func.json_extract(AiJob.input_ref_json, "$.day") == day,
    )
    if contact_id:
        stmt = stmt.where(func.json_extract(AiJob.input_ref_json, "$.refs.contact_id") == contact_id)
    else:
        stmt = stmt.where(func.json_extract(AiJob.input_ref_json, "$.refs.contact_id").is_(None))
    return session.scalars(stmt.order_by(AiJob.created_at.desc()).limit(1)).first()


def hook_drop_flags(flags: Any) -> list[str]:
    """The flags that keep a hook sentence out of a campaign message. A hook goes into a first message
    nobody rewrites, so it follows the shared policy's rule for unedited use (``policy.blocking_unedited``:
    every hard and every soft flag; an invented fact such as ``uncited`` or ``unsupported_number:*`` drops
    it)."""

    return policy.blocking_unedited(flags)


def _usable_hook(output: dict[str, Any]) -> str | None:
    return hook_outcome(output, None)["sentence"]


def hook_outcome(output: dict[str, Any] | None, job_id: str | None) -> dict[str, Any]:
    """``{sentence, job_id, flags, dropped, drop_flags}``: ``sentence`` is None when the hook must not be
    used; ``dropped`` is True when the model wrote one that was refused (the campaign shows the yellow
    ``ai_hook_dropped``)."""

    sentence = str((output or {}).get("sentence") or "").strip()
    flags = [str(f) for f in ((output or {}).get("flags") or [])]
    drop = hook_drop_flags(flags)
    if not sentence and "empty" not in drop:
        drop.append("empty")
    usable = sentence if not drop else None
    return {"sentence": usable, "job_id": job_id, "flags": flags, "dropped": bool(drop), "drop_flags": drop}


async def hook_sentence_detail(
    session: Session, company: Any, contact: Any, context: dict[str, Any]
) -> dict[str, Any] | None:
    """The registered hook writer: the outcome of ``hook_sentence`` for a campaign recipient (cached per
    company, contact and Riyadh day), or None when no hook was written (AI off, no company, model error)."""

    try:
        if company is None or not runtime.hooks_active():
            return None
        if not runtime.ai_settings(session).get("enabled", True):
            return None
        contact_id = getattr(contact, "id", None)
        day = riyadh_today().isoformat()
        key = (company.id, contact_id, day)
        if key in _hook_cache:
            return _hook_cache[key]
        job = cached_hook(session, company.id, contact_id, day)
        if job is not None:
            outcome = hook_outcome(job_result(job), job.id)
            _hook_cache[key] = outcome
            return outcome
        result = await run_job_ex(
            session,
            "hook_sentence",
            {"company_id": company.id, "contact_id": contact_id},
            actor_user_id=(context or {}).get("actor_user_id"),
            persist="deferred",
            suggest=False,
        )
        outcome = hook_outcome(result.output, result.job.id)
        if outcome["dropped"]:
            log.info("hook sentence for company %s dropped: %s", company.id, outcome["drop_flags"])
        _hook_cache[key] = outcome
        if len(_hook_cache) > 5000:
            _hook_cache.clear()
        return outcome
    except Exception:  # noqa: BLE001 - the campaign renders without a hook instead
        log.exception("hook sentence for company %s failed", getattr(company, "id", None))
        return None


async def write_hook_sentence(
    session: Session, company: Any, contact: Any, context: dict[str, Any]
) -> str | None:
    """The usable sentence only (None when dropped or on any problem); never raises."""

    outcome = await hook_sentence_detail(session, company, contact, context)
    return outcome["sentence"] if outcome else None


# --------------------------------------------------------------------------------------------------------
# Proofreader
# --------------------------------------------------------------------------------------------------------
async def proofread_text(session: Session, text: str, placeholders: list[str]) -> dict[str, Any] | None:
    try:
        if not text or not text.strip() or not runtime.hooks_active():
            return None
        if not runtime.ai_settings(session).get("enabled", True):
            return None
        result = await run_job_ex(
            session,
            "proofread",
            {"text": text, "placeholders": list(placeholders or [])},
            persist="deferred",
            suggest=False,
        )
        out = result.output
        return {
            "corrected_text": out["corrected_text"],
            "changes": out["changes"],
            "tone_flags": out["tone_flags"],
            "structure_ok": out.get("structure_ok"),
            "flags": out.get("flags", []),
            "job_id": result.job.id,
        }
    except Exception:  # noqa: BLE001
        log.exception("proofreader hook failed")
        return None


# --------------------------------------------------------------------------------------------------------
# Registration
# --------------------------------------------------------------------------------------------------------
HOOKS = (
    ("register_inbound_hook", triage_inbound),
    ("register_hook_writer", hook_sentence_detail),
    ("register_proofreader", proofread_text),
)


def register_wa_hooks() -> dict[str, bool]:
    """Register the three hooks with ``app.wa.hooks`` when that module exists; tolerant otherwise."""

    registered.clear()
    try:
        from app.wa import hooks as wa_hooks  # type: ignore[attr-defined]
    except ImportError as exc:
        log.info("app.wa.hooks not available (%s); AI hooks not registered", exc)
        return dict(registered)
    except Exception:  # noqa: BLE001
        log.exception("app.wa.hooks failed to import; AI hooks not registered")
        return dict(registered)
    for name, fn in HOOKS:
        register = getattr(wa_hooks, name, None)
        if not callable(register):
            log.warning("app.wa.hooks has no %s(); skipped", name)
            registered[name] = False
            continue
        try:
            register(fn)
            registered[name] = True
        except Exception:  # noqa: BLE001
            log.exception("%s failed", name)
            registered[name] = False
    return dict(registered)


@plugins.on_startup
async def _startup_hooks() -> None:
    global _main_loop
    _main_loop = asyncio.get_running_loop()
    register_wa_hooks()


@plugins.on_shutdown
async def _shutdown_hooks() -> None:
    global _main_loop
    for task in list(_tasks):
        task.cancel()
    await asyncio.gather(*list(_tasks), return_exceptions=True)
    _tasks.clear()
    try:
        await asyncio.wait_for(drain_background(), 10)
    except TimeoutError:
        log.warning("deferred AI writes still running at shutdown")
    _latest_message.clear()
    _hook_cache.clear()
    _main_loop = None
