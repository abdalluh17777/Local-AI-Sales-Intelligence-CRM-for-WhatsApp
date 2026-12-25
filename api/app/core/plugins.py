"""Plugin registry: startup/shutdown hooks and extra routers, collected at import time.

Later work packages (``app.wa``, ``app.campaigns``, ``app.ai``) register themselves without editing
``main.py``::

    from app.core import plugins

    @plugins.on_startup
    async def start_dispatcher(app):      # sync or async; the ``app`` argument is optional
        ...

    @plugins.on_shutdown
    def stop_dispatcher():
        ...

    plugins.register_router(router)                 # mounted under /api
    plugins.register_router(internal_router, internal=True)   # mounted at the root (e.g. /internal/wa/events)
"""

from __future__ import annotations

import importlib
import inspect
import logging
import pkgutil
from collections.abc import Callable
from types import ModuleType
from typing import Any

from fastapi import APIRouter, FastAPI

log = logging.getLogger("app.plugins")

Hook = Callable[..., Any]

_startup: list[Hook] = []
_shutdown: list[Hook] = []
_routers: list[tuple[APIRouter, bool]] = []

EXTENSION_PACKAGES = ("app.wa", "app.campaigns", "app.ai", "app.integrations", "app.voice", "app.email")
load_errors: dict[str, str] = {}


def on_startup(fn: Hook) -> Hook:
    if fn not in _startup:
        _startup.append(fn)
    return fn


def on_shutdown(fn: Hook) -> Hook:
    if fn not in _shutdown:
        _shutdown.append(fn)
    return fn


def register_router(router: APIRouter, *, internal: bool = False) -> APIRouter:
    if all(r is not router for r, _ in _routers):
        _routers.append((router, internal))
    return router


def startup_hooks() -> list[Hook]:
    return list(_startup)


def shutdown_hooks() -> list[Hook]:
    return list(_shutdown)


async def _call(fn: Hook, app: FastAPI) -> None:
    params = [
        p
        for p in inspect.signature(fn).parameters.values()
        if p.default is inspect.Parameter.empty and p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)
    ]
    result = fn(app) if params else fn()
    if inspect.isawaitable(result):
        await result


async def run_startup(app: FastAPI) -> None:
    for fn in list(_startup):
        await _call(fn, app)


async def run_shutdown(app: FastAPI) -> None:
    for fn in reversed(list(_shutdown)):
        try:
            await _call(fn, app)
        except Exception:  # shutdown must continue for the other hooks
            log.exception("shutdown hook %s failed", getattr(fn, "__qualname__", fn))


def _include_module_router(app: FastAPI, module: ModuleType) -> None:
    router = getattr(module, "router", None)
    if isinstance(router, APIRouter):
        internal = bool(getattr(module, "INTERNAL", False))
        app.include_router(router, prefix="" if internal else "/api")


def include_package_routers(app: FastAPI, package: ModuleType) -> None:
    """Import every module of ``package`` and mount its ``router`` (``INTERNAL = True`` -> at the root)."""

    for info in sorted(pkgutil.iter_modules(package.__path__), key=lambda m: m.name):
        if info.name.startswith("_"):
            continue
        module = importlib.import_module(f"{package.__name__}.{info.name}")
        _include_module_router(app, module)


def import_extensions() -> list[ModuleType]:
    """Import ``app.wa``, ``app.campaigns``, ``app.ai`` when present (a broken one is logged, not fatal)."""

    loaded: list[ModuleType] = []
    for name in EXTENSION_PACKAGES:
        try:
            module = importlib.import_module(name)
        except ModuleNotFoundError as exc:
            if exc.name == name:
                continue  # package not created yet
            load_errors[name] = f"{type(exc).__name__}: {exc}"
            log.exception("extension %s failed to import", name)
            continue
        except Exception as exc:  # noqa: BLE001 - keep the CRM running without the extension
            load_errors[name] = f"{type(exc).__name__}: {exc}"
            log.exception("extension %s failed to import", name)
            continue
        load_errors.pop(name, None)
        loaded.append(module)
    return loaded


def mount_extensions(app: FastAPI, modules: list[ModuleType]) -> None:
    for module in modules:
        _include_module_router(app, module)
        sub = getattr(module, "routers", None)
        if sub is None:
            try:
                sub = importlib.import_module(f"{module.__name__}.routers")
            except ModuleNotFoundError as exc:
                if exc.name != f"{module.__name__}.routers":
                    raise
                sub = None
        if sub is not None and hasattr(sub, "__path__"):
            include_package_routers(app, sub)


def mount_registered_routers(app: FastAPI) -> None:
    for router, internal in _routers:
        app.include_router(router, prefix="" if internal else "/api")
