"""Health registry. ``/health`` must answer fast even when a component hangs.

Register a component from any package::

    from app.core import health

    async def ollama_health() -> dict:          # or return a plain status string
        return {"status": "ok", "model": "crm-assistant"}

    health.register("ollama", ollama_health)

Each check runs with ``asyncio.wait_for(..., 1.5 s)``; a timeout is reported as ``{"status": "unreachable"}``
and an exception as ``{"status": "error", "error": "..."}``. Results are cached for a few seconds and
refreshed in the background, so ``/health`` returns within ~0.3 s using the latest known state
(``"checking"`` until the first result arrives).
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import time
from collections.abc import Awaitable, Callable
from typing import Any

from app.core.time import now_utc

CheckFn = Callable[[], Awaitable[Any] | Any]

CHECK_TIMEOUT_SECONDS = 1.5
RESPONSE_BUDGET_SECONDS = 0.25
CACHE_TTL_SECONDS = 5.0


class HealthRegistry:
    def __init__(self) -> None:
        self._checks: dict[str, CheckFn] = {}
        self._cache: dict[str, dict[str, Any]] = {}
        self._checked_at = 0.0
        self._task: asyncio.Task[None] | None = None

    def register(self, name: str, fn: CheckFn) -> CheckFn:
        self._checks[name] = fn
        self._cache.pop(name, None)
        self._checked_at = 0.0
        return fn

    def unregister(self, name: str) -> None:
        self._checks.pop(name, None)
        self._cache.pop(name, None)

    def names(self) -> list[str]:
        return list(self._checks)

    async def _run_one(self, name: str, fn: CheckFn) -> tuple[str, dict[str, Any]]:
        try:
            if inspect.iscoroutinefunction(fn):
                result = await asyncio.wait_for(fn(), CHECK_TIMEOUT_SECONDS)
            else:
                result = await asyncio.wait_for(asyncio.to_thread(fn), CHECK_TIMEOUT_SECONDS)
                if inspect.isawaitable(result):
                    result = await asyncio.wait_for(result, CHECK_TIMEOUT_SECONDS)
        except TimeoutError:
            return name, {"status": "unreachable"}
        except Exception as exc:  # noqa: BLE001
            return name, {"status": "error", "error": f"{type(exc).__name__}: {exc}"[:300]}
        if isinstance(result, str):
            result = {"status": result}
        elif not isinstance(result, dict):
            result = {"status": "ok" if result in (True, None) else "error"}
        result.setdefault("status", "ok")
        return name, result

    async def _run_and_store(self, name: str, fn: CheckFn) -> None:
        _, result = await self._run_one(name, fn)
        if name in self._checks:
            self._cache[name] = {**result, "checked_at": now_utc().isoformat()}

    async def refresh(self) -> None:
        """Run every check concurrently; each result is cached as soon as it is known."""

        await asyncio.gather(*(self._run_and_store(n, f) for n, f in list(self._checks.items())))
        self._checked_at = time.monotonic()

    async def snapshot(self, budget: float = RESPONSE_BUDGET_SECONDS) -> dict[str, dict[str, Any]]:
        stale = time.monotonic() - self._checked_at > CACHE_TTL_SECONDS
        if self._checks and stale and (self._task is None or self._task.done()):
            self._task = asyncio.create_task(self.refresh())
        # Wait (within the budget) only for components that have never reported; stale ones answer from cache.
        deadline = time.monotonic() + budget
        while (
            self._task is not None
            and not self._task.done()
            and any(n not in self._cache for n in self._checks)
            and time.monotonic() < deadline
        ):
            await asyncio.sleep(0.02)
        return {name: dict(self._cache.get(name, {"status": "checking"})) for name in self._checks}

    async def aclose(self) -> None:
        if self._task is not None and not self._task.done():
            self._task.cancel()
            with contextlib.suppress(BaseException):
                await self._task
        self._task = None


registry = HealthRegistry()


def register(name: str, fn: CheckFn) -> CheckFn:
    return registry.register(name, fn)


def unregister(name: str) -> None:
    registry.unregister(name)
