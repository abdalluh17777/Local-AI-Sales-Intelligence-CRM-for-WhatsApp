"""Startup/shutdown of the AI layer: Ollama health component, first-run memory seed, background cleanup.
The model keeper (GPU load at startup, keep-alive pings) registers its own hooks in ``app.ai.keeper``."""

from __future__ import annotations

import asyncio
import logging

from app.ai import keeper, runtime
from app.ai.memory import import_if_empty
from app.core import health, plugins
from app.core.config import get_settings
from app.db.session import write_session

log = logging.getLogger("app.ai")


def seed_memory() -> None:
    settings = get_settings()
    try:
        with write_session() as session:
            import_if_empty(session, settings.knowledge_dir)
    except Exception:  # noqa: BLE001 - the CRM starts even with a broken seed
        log.exception("memory seed from %s failed", settings.knowledge_dir)


@plugins.on_startup
async def _ai_startup() -> None:
    runtime.status_cache.clear()
    health.register("ollama", keeper.ollama_health)
    await asyncio.to_thread(seed_memory)


@plugins.on_shutdown
async def _ai_shutdown() -> None:
    await runtime.status_cache.aclose()
