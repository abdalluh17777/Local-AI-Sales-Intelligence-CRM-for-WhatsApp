"""Runtime glue for the AI layer: the ``ai`` setting read at call time, the LLM factory, the cached model
status behind ``/health`` (the keeper's state is merged in by :func:`app.ai.keeper.model_status`) and the
switch that keeps automatic hooks quiet in other packages' test runs."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import time
from typing import Any

from sqlalchemy.orm import Session

from app.ai.llm import KEEP_ALIVE, LLM
from app.core.config import get_settings
from app.core.errors import AppError
from app.schemas.settings import DEFAULT_CLAIM_WORDS
from app.services.settings import get_setting

log = logging.getLogger("app.ai")

AI_DEFAULTS: dict[str, Any] = {
    "model": "crm-assistant",
    "temperature_drafts": 0.7,
    "temperature_structured": 0.2,
    "think_on_triage": False,
    "enabled": True,
    "keep_loaded": True,
    "claim_words": list(DEFAULT_CLAIM_WORDS),
}

# ``None`` = automatic: hooks called by other packages (inbound triage, campaign hook writer, proofreader) are
# active, except while pytest runs another package's tests (they would otherwise reach the real GPU). Tests of
# this package set it to True explicitly.
AUTO_HOOKS: bool | None = None


def hooks_active() -> bool:
    if AUTO_HOOKS is not None:
        return AUTO_HOOKS
    return "PYTEST_CURRENT_TEST" not in os.environ


def ai_settings(session: Session | None) -> dict[str, Any]:
    """The ``ai`` setting merged over the defaults (read at call time, so changes apply immediately)."""

    value: Any = None
    if session is not None:
        try:
            value = get_setting(session, "ai")
        except Exception:  # noqa: BLE001 - a broken settings row must not break the AI layer
            log.exception("could not read the ai setting")
    merged = {**AI_DEFAULTS, "model": get_settings().model or AI_DEFAULTS["model"]}
    if isinstance(value, dict):
        merged.update({k: v for k, v in value.items() if v is not None})
    return merged


def ensure_enabled(ai: dict[str, Any]) -> None:
    if not ai.get("enabled", True):
        raise AppError("ai_disabled", "المساعد الذكي معطّل من الإعدادات (الذكاء الاصطناعي)", 409)


def get_llm(ai: dict[str, Any] | None = None) -> LLM:
    """The client for the configured model. Every call keeps the model resident for ``KEEP_ALIVE`` while
    ``ai.keep_loaded`` is on (default); off, requests carry no ``keep_alive`` (the server default applies)."""

    settings = get_settings()
    model = (ai or {}).get("model") or settings.model or "crm-assistant"
    keep = (ai or {}).get("keep_loaded", True) is not False
    return LLM(settings.ollama_url, model, keep_alive=KEEP_ALIVE if keep else None)


# --------------------------------------------------------------------------------------------------------
# Model status cache (health budget is 1.5 s; Ollama can be slow to answer /api/ps while it loads a model)
# --------------------------------------------------------------------------------------------------------
STATUS_TTL_SECONDS = 15.0
HEALTH_WAIT_SECONDS = 1.2


class StatusCache:
    def __init__(self) -> None:
        self.value: dict[str, Any] | None = None
        self.checked_at = 0.0
        self.key: tuple[str, str] | None = None
        self._task: asyncio.Task[dict[str, Any]] | None = None

    def clear(self) -> None:
        self.value = None
        self.checked_at = 0.0
        self.key = None
        self._task = None

    def _current_key(self) -> tuple[str, str]:
        settings = get_settings()
        return settings.ollama_url, self._model()

    @staticmethod
    def _model() -> str:
        from app.db.session import read_session

        try:
            with read_session() as s:
                return str(ai_settings(s)["model"])
        except Exception:  # noqa: BLE001
            return get_settings().model or "crm-assistant"

    async def refresh(self) -> dict[str, Any]:
        url, model = await asyncio.to_thread(self._current_key)
        status = await LLM(url, model).status()
        status["checked_at"] = time.time()
        self.value, self.checked_at, self.key = status, time.monotonic(), (url, model)
        return status

    def _ensure_task(self) -> asyncio.Task[dict[str, Any]]:
        loop = asyncio.get_running_loop()
        task = self._task
        if task is None or task.done() or task.get_loop() is not loop:
            task = loop.create_task(self.refresh())
            self._task = task
        return task

    def fresh(self) -> bool:
        return self.value is not None and time.monotonic() - self.checked_at < STATUS_TTL_SECONDS

    async def get(self, wait: float = HEALTH_WAIT_SECONDS) -> dict[str, Any]:
        """Latest status; refreshes in the background when stale and waits at most ``wait`` seconds."""

        if self.fresh():
            assert self.value is not None
            return dict(self.value)
        task = self._ensure_task()
        try:
            return dict(await asyncio.wait_for(asyncio.shield(task), wait))
        except TimeoutError:
            if self.value is not None:
                return {**self.value, "stale": True}
            return {"status": "checking"}
        except Exception as exc:  # noqa: BLE001
            return {"status": "error", "error": f"{type(exc).__name__}: {exc}"[:300]}

    async def aclose(self) -> None:
        task = self._task
        self._task = None
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(BaseException):
                await task


status_cache = StatusCache()
