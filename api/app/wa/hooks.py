"""Hook registry the AI package (``app.ai``) plugs into. WhatsApp and campaign code only calls these.

* ``register_inbound_hook(fn)``: ``await fn(session, conversation, message)`` for every inbound message,
  inside the webhook's write transaction (after the message row is flushed). Do quick DB work only and
  schedule slow work (LLM calls) as a background task with its own ``write_session()``: the write lock is
  held while hooks run. Never call ``session.commit()`` and never open ``write_session()`` here.
* ``register_hook_writer(fn)``: ``await fn(session, company, contact_or_None, context) -> str | dict | None``
  writes the personalised "hook" sentence for a campaign recipient (``context`` is the render context:
  company, contact, research, sender). A dict is ``{sentence, job_id, flags, dropped, drop_flags}``
  (``write_hook_detail``). One writer; the last registration wins.
* ``register_proofreader(fn)``: ``await fn(session, text, placeholders) -> {"corrected_text", "changes",
  "tone_flags"} | None``. ``placeholders`` are the Jinja tokens that must survive byte-for-byte.
* The hook writer and the proofreader are called with a read-only session and without the write lock
  (they may be slow); whatever they want to persist they write themselves.

Every call is isolated: exceptions are logged and swallowed, and each call runs in a SAVEPOINT so a failing
hook cannot poison the caller's transaction.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy.orm import Session

from app.models.companies import Company
from app.models.contacts import Contact
from app.models.whatsapp import Conversation, Message

log = logging.getLogger("app.wa.hooks")

InboundHook = Callable[[Session, Conversation, Message], Awaitable[None]]
HookWriter = Callable[
    [Session, Company, Contact | None, dict], Awaitable[str | dict | None]
]  # dict = render context
Proofreader = Callable[[Session, str, list[str]], Awaitable[dict | None]]

_inbound_hooks: list[InboundHook] = []
_hook_writer: HookWriter | None = None
_proofreader: Proofreader | None = None


def register_inbound_hook(fn: InboundHook) -> None:
    if fn not in _inbound_hooks:
        _inbound_hooks.append(fn)


def register_hook_writer(fn: HookWriter) -> None:
    global _hook_writer
    _hook_writer = fn


def register_proofreader(fn: Proofreader) -> None:
    global _proofreader
    _proofreader = fn


def has_hook_writer() -> bool:
    return _hook_writer is not None


def has_proofreader() -> bool:
    return _proofreader is not None


def clear() -> None:
    """Remove every registration (tests)."""

    global _hook_writer, _proofreader
    _inbound_hooks.clear()
    _hook_writer = None
    _proofreader = None


async def _guarded(session: Session, label: str, call: Callable[[], Awaitable[Any]]) -> tuple[bool, Any]:
    nested = None
    try:
        nested = session.begin_nested()
    except Exception:  # noqa: BLE001 - no savepoint support: run without one
        nested = None
    try:
        result = await call()
    except Exception:  # noqa: BLE001 - hooks never break the caller
        log.exception("%s failed", label)
        if nested is not None and nested.is_active:
            try:
                nested.rollback()
            except Exception:  # noqa: BLE001
                log.exception("rollback of %s savepoint failed", label)
        return False, None
    if nested is not None and nested.is_active:
        nested.commit()
    return True, result


async def run_inbound_hooks(session: Session, conversation: Conversation, message: Message) -> None:
    """Run every inbound hook; catches and logs exceptions, never raises."""

    for fn in list(_inbound_hooks):
        name = getattr(fn, "__qualname__", repr(fn))
        await _guarded(session, f"inbound hook {name}", lambda fn=fn: fn(session, conversation, message))


async def write_hook_detail(
    session: Session, company: Company, contact: Contact | None, context: dict
) -> dict[str, Any] | None:
    """``{sentence, job_id, flags, dropped, drop_flags}`` from the writer, or None when no writer is
    registered, it returned nothing or failed. A writer may return a plain string (the sentence) or such a
    dict; ``dropped`` = the writer refused the sentence it got (the campaign shows ``ai_hook_dropped``)."""

    writer = _hook_writer
    if writer is None:
        return None
    ok, result = await _guarded(session, "hook writer", lambda: writer(session, company, contact, context))
    if not ok or result is None:
        return None
    if isinstance(result, str):
        result = {"sentence": result}
    if not isinstance(result, dict):
        return None
    sentence = result.get("sentence")
    sentence = sentence.strip() if isinstance(sentence, str) else ""
    flags = [str(f) for f in (result.get("flags") or [])]
    drop_flags = [str(f) for f in (result.get("drop_flags") or [])]
    return {
        "sentence": sentence or None,
        "job_id": result.get("job_id"),
        "flags": flags,
        "dropped": bool(result.get("dropped")),
        "drop_flags": drop_flags,
    }


async def write_hook(
    session: Session, company: Company, contact: Contact | None, context: dict
) -> str | None:
    """The personalised hook sentence, or None when no writer is registered, it returned nothing or failed."""

    detail = await write_hook_detail(session, company, contact, context)
    return detail["sentence"] if detail else None


async def proofread(session: Session, text: str, placeholders: list[str]) -> dict | None:
    """Proofreading result ``{"corrected_text", "changes", "tone_flags"}`` or None (no proofreader /
    error)."""

    reader = _proofreader
    if reader is None:
        return None
    ok, result = await _guarded(session, "proofreader", lambda: reader(session, text, list(placeholders)))
    if not ok or not isinstance(result, dict):
        return None
    changes = result.get("changes")
    flags = result.get("tone_flags")
    return {
        **result,
        "corrected_text": result.get("corrected_text")
        if isinstance(result.get("corrected_text"), str)
        else None,
        "changes": changes if isinstance(changes, list) else [],
        "tone_flags": flags if isinstance(flags, list) else [],
    }
