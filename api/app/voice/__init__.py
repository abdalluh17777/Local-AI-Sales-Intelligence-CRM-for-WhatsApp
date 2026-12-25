"""Voice: Whisper (faster-whisper ``large-v3-turbo``) on the GPU.

* ``POST /api/voice/transcribe`` -- an audio file -> text (nothing stored);
* ``POST /api/voice/memo`` -- a call memo -> transcript + ``call_note_structure`` -> a ``call_note``
  suggestion
  (the audio is kept as an attachment);
* inbound WhatsApp voice notes are transcribed in the background (``app.voice.inbound``);
* ``/health`` component ``whisper``.
"""

from __future__ import annotations

import asyncio
import logging

from app.core import health, plugins
from app.voice import engine, inbound
from app.voice.api import router  # noqa: F401  (mounted under /api by app.core.plugins)

log = logging.getLogger("app.voice")


def whisper_health() -> dict:
    return engine.get_transcriber().status()


health.register("whisper", whisper_health)


@plugins.on_startup
async def _startup_voice() -> None:
    inbound.bind_loop(asyncio.get_running_loop())
    try:
        from app.wa import hooks as wa_hooks

        wa_hooks.register_inbound_hook(inbound.on_inbound)
    except Exception:  # noqa: BLE001 - no WhatsApp package: voice notes are simply not transcribed
        log.exception("voice: inbound hook not registered")


@plugins.on_shutdown
async def _shutdown_voice() -> None:
    await inbound.cancel_all()
    inbound.bind_loop(None)
