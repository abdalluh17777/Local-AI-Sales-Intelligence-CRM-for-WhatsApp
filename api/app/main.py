"""Application factory: routers, error handlers, lifespan (migrations, seeding, plugins), static web build.

``uvicorn app.main:app`` works (``app`` is created lazily on first access, so importing this module in tests
has no side effects); tests call ``create_app(Settings(...))``.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from app import __version__, routers
from app import models as _models  # noqa: F401  (registers every table)
from app.core import plugins
from app.core.config import Settings, get_settings, load_secrets, set_settings
from app.core.errors import error_body, install_error_handlers
from app.core.health import registry as health_registry
from app.core.logging import RequestLogMiddleware, setup_logging
from app.core.principal import ApiTokenMiddleware
from app.core.security import COOKIE_NAME, LoginThrottle, SessionManager
from app.core.ws import hub
from app.db import session as db_session

log = logging.getLogger("app.main")

RESERVED_PREFIXES = ("/api", "/internal", "/health", "/docs", "/redoc", "/openapi.json")

NOT_BUILT_HTML = """<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,
initial-scale=1"><title>AI Sales CRM</title>
<style>body{font-family:system-ui,"Segoe UI",Tahoma,sans-serif;background:#f7f7f8;color:#1c1c1f;display:flex;
min-height:100vh;align-items:center;justify-content:center;margin:0}main{max-width:560px;padding:32px;
border:1px solid #e3e3e6;border-radius:12px;background:#fff}code{direction:ltr;unicode-bidi:embed}</style>
</head><body><main><h1>الواجهة غير مبنية بعد</h1>
<p>الواجهة غير مبنية بعد — شغّل <code>scripts\\update.ps1</code> ثم أعد تحميل الصفحة.</p>
<p>الخادم يعمل: <a href="/health">/health</a> · <a href="/docs">/docs</a></p></main></body></html>
"""


def _seed(settings: Settings) -> None:
    from app.services.seed import seed_reference_data

    with db_session.write_session() as session:
        seed_reference_data(session, settings.model)


def write_openapi(app: FastAPI, path: Path) -> bool:
    """Write the OpenAPI document atomically; returns True when the file changed."""

    content = json.dumps(app.openapi(), ensure_ascii=False, indent=2) + "\n"
    try:
        if path.exists() and path.read_text(encoding="utf-8") == content:
            return False
    except OSError:
        pass
    tmp = path.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(content, encoding="utf-8")
    os.replace(tmp, path)
    return True


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    hub.bind_loop(asyncio.get_running_loop())
    await run_in_threadpool(db_session.run_migrations, settings)
    await run_in_threadpool(_seed, settings)
    if settings.write_openapi:
        try:
            write_openapi(app, settings.openapi_path)
        except OSError:
            log.exception("could not write %s", settings.openapi_path)
    await plugins.run_startup(app)
    log.info("AI Sales CRM API %s ready (db %s)", __version__, settings.db_path)
    try:
        yield
    finally:
        await plugins.run_shutdown(app)
        await hub.close_all()
        await health_registry.aclose()
        hub.bind_loop(None)
        db_session.dispose()


def _mount_spa(app: FastAPI, settings: Settings) -> None:
    dist = Path(settings.web_dist)

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa(full_path: str, request: Request) -> Response:
        path = "/" + full_path
        if any(path == p or path.startswith(p + "/") for p in RESERVED_PREFIXES):
            return JSONResponse(error_body("not_found", "المورد المطلوب غير موجود"), status_code=404)
        index = dist / "index.html"
        if not index.is_file():
            return HTMLResponse(NOT_BUILT_HTML, status_code=200)
        if full_path:
            candidate = (dist / full_path).resolve()
            try:
                candidate.relative_to(dist.resolve())
            except ValueError:
                candidate = None  # type: ignore[assignment]
            if candidate is not None and candidate.is_file():
                headers = (
                    {"Cache-Control": "public, max-age=31536000, immutable"}
                    if full_path.startswith("assets/")
                    else {"Cache-Control": "no-cache"}
                )
                return FileResponse(candidate, headers=headers)
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")
LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost"}


class DocsGuard:
    """``/docs``, ``/redoc`` and ``/openapi.json`` need a signed-in session when LAN access is enabled (the
    ``lan_enabled`` setting or ``SALESAI_LAN_ENABLED``); requests from this PC (loopback) are always
    allowed."""

    CACHE_SECONDS = 5.0

    def __init__(self, app: FastAPI, settings: Settings) -> None:
        self.app = app
        self.settings = settings
        self._cached: tuple[float, bool] = (float("-inf"), False)

    def lan_enabled(self) -> bool:
        if self.settings.lan_enabled:
            return True
        now = time.monotonic()
        if now - self._cached[0] < self.CACHE_SECONDS:
            return self._cached[1]
        try:
            from app.services.settings import get_setting

            with db_session.read_session() as s:
                value = get_setting(s, "lan_enabled") is True
        except Exception:  # noqa: BLE001 - unreadable setting: treat as loopback-only (no guard needed)
            value = False
        self._cached = (now, value)
        return value

    def signed_in(self, cookie: str | None) -> bool:
        with db_session.read_session() as s:
            return self.app.state.sessions.resolve(s, cookie) is not None

    async def check(self, request: Request) -> Response | None:
        path = request.url.path
        if not any(path == p or path.startswith(p + "/") for p in DOCS_PATHS):
            return None
        host = request.client.host if request.client else None
        if host in LOOPBACK_HOSTS or not await run_in_threadpool(self.lan_enabled):
            return None
        if await run_in_threadpool(self.signed_in, request.cookies.get(COOKIE_NAME)):
            return None
        return JSONResponse(error_body("auth_required", "سجّل الدخول أولاً"), status_code=401)


class DocsGuardMiddleware:
    """Pure ASGI wrapper around ``DocsGuard`` (WebSockets and other paths pass straight through)."""

    def __init__(self, app: Any, guard: DocsGuard) -> None:
        self.app = app
        self.guard = guard

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope.get("type") == "http":
            denied = await self.guard.check(Request(scope))
            if denied is not None:
                await denied(scope, receive, send)
                return
        await self.app(scope, receive, send)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = set_settings(settings or get_settings())
    settings.ensure_dirs()
    setup_logging(settings)
    secrets_existed = settings.secrets_path.exists()
    secrets = load_secrets(settings)
    db_session.configure(settings)

    app = FastAPI(
        title="AI Sales CRM API",
        version=__version__,
        lifespan=lifespan,
        openapi_url="/openapi.json",
        docs_url="/docs",
        redoc_url=None,
    )
    app.state.settings = settings
    app.state.secrets = secrets
    app.state.secrets_created = not secrets_existed  # a running gateway would still hold the old token
    app.state.sessions = SessionManager(secrets.session_secret, settings.session_hours)
    app.state.login_throttle = LoginThrottle(
        reset_marker=settings.throttle_reset_path, state_path=settings.throttle_state_path
    )

    install_error_handlers(app)
    app.add_middleware(ApiTokenMiddleware)  # Authorization: Bearer <api token> on /api/*
    app.add_middleware(RequestLogMiddleware)
    app.add_middleware(DocsGuardMiddleware, guard=DocsGuard(app, settings))

    routers.include_all(app)
    extensions = plugins.import_extensions()
    plugins.mount_extensions(app, extensions)
    plugins.mount_registered_routers(app)
    _mount_spa(app, settings)
    return app


_app: FastAPI | None = None


def __getattr__(name: str) -> Any:  # PEP 562: ``app.main:app`` is built on first access
    global _app
    if name == "app":
        if _app is None:
            _app = create_app()
        return _app
    raise AttributeError(name)
