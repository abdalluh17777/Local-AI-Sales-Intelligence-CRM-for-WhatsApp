"""Model keeper: the model is loaded on the GPU when the API starts and stays loaded while the CRM runs.

The CRM does not wait for the first AI request to load the model (a cold load takes
seconds to tens of seconds, and the shared server unloads an idle model after ``OLLAMA_KEEP_ALIVE`` = 30 min):

* at startup, when ``ai.enabled`` and ``ai.keep_loaded`` (default true) are on, a background task sends
  Ollama's documented load call ``POST /api/generate {"model", "prompt": "", "keep_alive": "1h"}``
  (:meth:`app.ai.llm.LLM.load`): the model goes into VRAM without generating. With ``num_gpu 999``
  (Modelfile) a GPU without room makes Ollama refuse, reported as ``error`` with the Arabic GPU message;
  there is never a CPU fallback;
* the same call is repeated every ``PING_SECONDS`` (10 min), so the model never reaches its expiry; every
  ``WATCH_SECONDS`` the keeper re-reads the ``ai`` setting and ``/api/ps`` (refreshing the status cache behind
  ``/health``) and loads at once a model that was unloaded meanwhile (``ollama stop``, a runner crash);
* the per-request ``keep_alive`` wins over the server default without touching the shared server's settings
  "1h" means the GPU is free again within an hour after the CRM stops;
* it never blocks startup, survives Ollama being down (retries after 5 s, doubling up to 60 s; one warning
  per outage) and stops on shutdown. ``ai.enabled = false`` or ``ai.keep_loaded = false`` stop the pings; the
  model then unloads by itself when its keep-alive runs out (no forced unload: another app may be using it).

Its state (``loading``, ``warmed_at``, ``last_ping_at``, the load error) is merged into the ``ollama`` health
component and ``GET /api/ai/status`` by :func:`model_status`. ``ACTIVE`` = None keeps it off under the test
settings (no test reaches a real model); ``tests/test_model_keeper.py`` turns it on against the fake Ollama.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from app.ai import runtime
from app.ai.llm import KEEP_ALIVE, UNAVAILABLE_PREFIX, ModelError
from app.core import plugins
from app.core.config import get_settings
from app.core.time import now_utc

log = logging.getLogger("app.ai.keeper")

PING_SECONDS = 600.0  # keep-alive ping while loaded (well inside the 1 h keep_alive and the 30 min default)
WATCH_SECONDS = 15.0  # setting + /api/ps check (= the status cache TTL, so /health never polls Ollama itself)
BACKOFF_START_SECONDS = 5.0
BACKOFF_MAX_SECONDS = 60.0
STOP_TIMEOUT_SECONDS = 5.0

LOADING_AR = "جارٍ تحميل النموذج على كرت الشاشة…"
FAILED_AR = "تعذر التحميل"
DOWN_AR = "خادم Ollama لا يعمل؛ يعيد النظام المحاولة تلقائيًا."
MISSING_AR = "النموذج «{model}» غير مثبت؛ شغّل START_CRM.bat لإنشائه."
RELOAD_AR = "النموذج غير محمّل الآن؛ يعيد النظام تحميله على كرت الشاشة خلال ثوانٍ."
DISABLED_AR = "الذكاء الاصطناعي معطّل من الإعدادات؛ لا يُبقى النموذج محمّلًا."

# None = automatic: on, except under the test settings. Tests of the keeper set it to True.
ACTIVE: bool | None = None

HEALTH_FIELDS = (
    "status",
    "ollama",
    "model",
    "installed",
    "loaded",
    "loading",
    "keep_loaded",
    "enabled",
    "gpu_percent",
    "vram_gb",
    "warmed_at",
    "last_ping_at",
    "load_error",
    "message_ar",
    "warning_ar",
    "stale",
)


def keeper_wanted() -> bool:
    if ACTIVE is not None:
        return ACTIVE
    return not get_settings().testing


def backoff_delay(failures: int) -> float:
    """Seconds before the next attempt after ``failures`` failed ones in a row: 5, 10, 20, 40, then 60."""

    exponent = min(max(1, int(failures)) - 1, 16)
    return float(min(BACKOFF_MAX_SECONDS, BACKOFF_START_SECONDS * 2**exponent))


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _read_ai() -> dict[str, Any]:
    from app.db.session import read_session

    with read_session() as session:
        return runtime.ai_settings(session)


@dataclass
class KeeperState:
    running: bool = False
    keep_loaded: bool = False  # effective: ai.enabled and ai.keep_loaded
    enabled: bool | None = None
    model: str | None = None
    loading: bool = False  # a cold load is in flight
    warmed_at: datetime | None = None  # last load of a model that was not loaded
    last_ping_at: datetime | None = None  # last successful load / keep-alive call
    load_seconds: float | None = None
    error: str | None = None  # ModelError.reason of the last failed attempt
    error_ar: str | None = None


class ModelKeeper:
    def __init__(self) -> None:
        self.state = KeeperState()
        self.failures = 0
        self._pinged: float | None = None  # monotonic time of the last successful call
        self._task: asyncio.Task[None] | None = None
        self._wake: asyncio.Event | None = None
        self._stopping = False

    # -- lifecycle ---------------------------------------------------------------------------------------
    def start(self) -> bool:
        """Start the background task (returns at once; the load happens in the background)."""

        loop = asyncio.get_running_loop()
        task = self._task
        if task is not None and not task.done() and task.get_loop() is loop:
            return True
        self._task = None
        self.state = KeeperState()
        self.failures = 0
        self._pinged = None
        self._stopping = False
        if not keeper_wanted():
            return False
        self.state.running = True
        self._wake = asyncio.Event()
        self._task = loop.create_task(self._run(), name="ai-model-keeper")
        return True

    def poke(self) -> None:
        """Run the next check now instead of at the end of the current wait."""

        if self._wake is not None:
            self._wake.set()

    async def stop(self) -> None:
        """Stop the loop. Cancellation alone is not enough: on Windows a cancelled socket operation can come
        back as an I/O error that httpx maps to an HTTP error (the CancelledError never reaches the loop), so
        the loop also checks ``_stopping`` after every step, and the wait here is bounded."""

        self._stopping = True
        self.poke()
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            done, _ = await asyncio.wait({task}, timeout=STOP_TIMEOUT_SECONDS)
            if not done:
                log.warning("model keeper: did not stop within %.0f s; abandoned", STOP_TIMEOUT_SECONDS)
            elif not task.cancelled():
                with contextlib.suppress(BaseException):
                    task.result()  # retrieve it: no "exception was never retrieved" warning
        self.state.running = False
        self.state.loading = False
        self._wake = None

    async def _run(self) -> None:
        while not self._stopping:
            try:
                delay = await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the keeper must never die with the API still running
                log.exception("model keeper: unexpected error")
                self.failures += 1
                delay = backoff_delay(self.failures)
            if self._stopping:
                return
            await self._sleep(delay)

    async def _sleep(self, seconds: float) -> None:
        wake = self._wake
        if wake is None:
            await asyncio.sleep(seconds)
            return
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(wake.wait(), seconds)
        wake.clear()

    # -- one check ---------------------------------------------------------------------------------------
    async def tick(self) -> float:
        """Read the setting and the model status, load or ping when needed; returns the next delay."""

        ai = await asyncio.to_thread(_read_ai)
        s = self.state
        s.enabled = ai.get("enabled", True) is not False
        s.keep_loaded = s.enabled and ai.get("keep_loaded", True) is not False
        model = str(ai.get("model") or get_settings().model or "crm-assistant")
        if model != s.model:
            s.model, s.warmed_at, s.last_ping_at, s.load_seconds = model, None, None, None
            self._pinged = None
        if not s.keep_loaded:
            self._clear_error()
            s.loading = False
            self._pinged = None  # switched on again: ping at once
            return WATCH_SECONDS
        status = await runtime.status_cache.refresh()
        if not status.get("reachable"):
            return self._failed("ollama_down", DOWN_AR)
        if not status.get("installed"):
            return self._failed("model_missing", MISSING_AR.format(model=model))
        loaded = bool(status.get("loaded"))
        if loaded and self._pinged is not None and time.monotonic() - self._pinged < PING_SECONDS:
            return WATCH_SECONDS
        return await self._load(ai, cold=not loaded)

    async def _load(self, ai: dict[str, Any], *, cold: bool) -> float:
        s = self.state
        s.loading = cold
        started = time.perf_counter()
        done = False
        try:
            await runtime.get_llm(ai).load()
            done = True
        except ModelError as exc:
            return self._failed(exc.reason, exc.message_ar)
        finally:
            if not done:
                s.loading = False
        elapsed = time.perf_counter() - started
        now = now_utc()
        if cold or s.warmed_at is None:
            s.warmed_at, s.load_seconds = now, round(elapsed, 2)
        s.last_ping_at = now
        self._pinged = time.monotonic()
        if s.error is not None:
            log.info("model keeper: %s loaded again after %d failed attempt(s)", s.model, self.failures)
        elif cold:
            log.info(
                "model keeper: %s loaded on the GPU in %.1f s (keep_alive %s)", s.model, elapsed, KEEP_ALIVE
            )
        self._clear_error()
        with contextlib.suppress(Exception):
            await runtime.status_cache.refresh()  # /health and /api/ai/status show it at once
        s.loading = False
        return WATCH_SECONDS

    def _failed(self, reason: str, message_ar: str) -> float:
        s = self.state
        detail = message_ar.removeprefix(UNAVAILABLE_PREFIX).lstrip(" :").strip()
        first = s.error != reason
        s.error, s.error_ar = reason, f"{FAILED_AR}: {detail}"
        s.loading = False
        self.failures += 1
        delay = backoff_delay(self.failures)
        if first:
            log.warning(
                "model keeper: could not load %s (%s): %s; retrying in %.0f s, then at most every %.0f s",
                s.model,
                reason,
                detail,
                delay,
                BACKOFF_MAX_SECONDS,
            )
        else:
            log.debug("model keeper: attempt %d failed (%s); next in %.0f s", self.failures, reason, delay)
        return delay

    def _clear_error(self) -> None:
        self.state.error = self.state.error_ar = None
        self.failures = 0

    # -- status ------------------------------------------------------------------------------------------
    def describe(self, status: dict[str, Any]) -> dict[str, Any]:
        """Merge the keeper's state into a model status (``LLM.status()`` vocabulary)."""

        out = dict(status)
        s = self.state
        on = s.running and s.keep_loaded
        loaded = bool(out.get("loaded"))
        loading = on and s.loading and not loaded
        out.update(
            keep_loaded=on,
            loading=loading,
            warmed_at=_iso(s.warmed_at),
            last_ping_at=_iso(s.last_ping_at),
        )
        if s.running and s.enabled is False:
            out["enabled"] = False
            if not loaded and out.get("status") == "ok":
                out["message_ar"] = DISABLED_AR
        if not on:
            return out
        if loading:
            # Ollama may answer /api/ps slowly while it loads: the load call in flight proves it is up
            if out.get("status") in (None, "ok", "checking", "unreachable"):
                out["status"] = "ok"
            out["message_ar"] = LOADING_AR
        elif s.error and not loaded:
            if out.get("status") != "unreachable":
                out["status"] = "error"
            out["load_error"] = s.error
            out["message_ar"] = s.error_ar
        elif not loaded and out.get("status") == "ok":
            out["message_ar"] = RELOAD_AR
        return out

    def info(self) -> dict[str, Any]:
        s = self.state
        return {
            "running": s.running,
            "keep_loaded": s.running and s.keep_loaded,
            "loading": s.loading,
            "model": s.model,
            "warmed_at": s.warmed_at,
            "last_ping_at": s.last_ping_at,
            "load_seconds": s.load_seconds,
            "error": s.error,
            "error_ar": s.error_ar,
            "keep_alive": KEEP_ALIVE,
            "ping_seconds": PING_SECONDS,
        }


keeper = ModelKeeper()


async def model_status(wait: float = runtime.HEALTH_WAIT_SECONDS) -> dict[str, Any]:
    """The cached Ollama status with the keeper's state merged in."""

    return keeper.describe(await runtime.status_cache.get(wait))


async def ollama_health() -> dict[str, Any]:
    """Health component ``ollama`` (registered at startup by ``app.ai.startup``)."""

    status = await model_status()
    return {k: status[k] for k in HEALTH_FIELDS if k in status}


@plugins.on_startup
async def _start_keeper() -> None:
    keeper.start()  # background task: startup never waits for the model


@plugins.on_shutdown
async def _stop_keeper() -> None:
    await keeper.stop()
