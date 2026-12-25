"""Logging: rotating ``data/logs/api.log`` (5 x 5 MB, UTF-8) plus stdout, and a per-request log line."""

from __future__ import annotations

import logging
import os
import sys
import time
from logging.handlers import RotatingFileHandler
from pathlib import Path

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import Settings

_MARK = "_salesai_handler"
FORMAT = "%(asctime)s %(levelname)-7s %(name)s: %(message)s"

request_log = logging.getLogger("app.request")


class SafeRotatingFileHandler(RotatingFileHandler):
    """Rotating handler that keeps logging when Windows refuses to rename an open log file.

    The launcher may hold ``api.log`` open (stdout redirection); a failed rollover must not spam
    tracebacks or lose records, so rotation is skipped and the current file keeps growing until it can rotate.
    """

    def doRollover(self) -> None:  # noqa: N802 - stdlib name
        try:
            super().doRollover()
        except OSError:
            if self.stream is None:
                self.stream = self._open()


def _same_file(stream: object, path: Path) -> bool:
    """True when ``stream`` writes to ``path`` (e.g. a launcher redirected stdout into api.log)."""

    try:
        a = os.fstat(stream.fileno())  # type: ignore[attr-defined]
        b = os.stat(path)
    except (OSError, AttributeError, ValueError):
        return False
    return (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino)


def setup_logging(settings: Settings, level: int = logging.INFO) -> None:
    """(Re)configure the root logger; safe to call more than once (tests build many apps)."""

    root = logging.getLogger()
    for handler in list(root.handlers):
        if getattr(handler, _MARK, False):
            root.removeHandler(handler)
            handler.close()
    root.setLevel(level)
    formatter = logging.Formatter(FORMAT)

    logs_dir = Path(settings.logs_dir)
    logs_dir.mkdir(parents=True, exist_ok=True)
    file_handler = SafeRotatingFileHandler(
        logs_dir / "api.log", maxBytes=5 * 1024 * 1024, backupCount=5, encoding="utf-8", delay=True
    )
    file_handler.setFormatter(formatter)
    setattr(file_handler, _MARK, True)
    root.addHandler(file_handler)

    # Skip stdout when it already is api.log, so a redirecting launcher never gets duplicated lines.
    if settings.log_to_stdout and not _same_file(sys.stdout, logs_dir / "api.log"):
        stream = sys.stdout
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
        except (AttributeError, ValueError, OSError):
            pass
        stream_handler = logging.StreamHandler(stream)
        stream_handler.setFormatter(formatter)
        setattr(stream_handler, _MARK, True)
        root.addHandler(stream_handler)

    for noisy in ("uvicorn.access", "watchfiles", "httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def shutdown_logging() -> None:
    root = logging.getLogger()
    for handler in list(root.handlers):
        if getattr(handler, _MARK, False):
            root.removeHandler(handler)
            handler.close()


class RequestLogMiddleware:
    """Pure ASGI middleware: one line per HTTP request (method, path, status, ms, user id)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        start = time.perf_counter()
        status_holder = {"status": 500}

        async def _send(message: Message) -> None:
            if message["type"] == "http.response.start":
                status_holder["status"] = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, _send)
        finally:
            ms = (time.perf_counter() - start) * 1000
            state = scope.get("state") or {}
            user_id = state.get("user_id") if isinstance(state, dict) else None
            path = scope.get("path", "")
            if not path.startswith("/assets/"):
                request_log.info(
                    "%s %s %s %.1fms user=%s",
                    scope.get("method"),
                    path,
                    status_holder["status"],
                    ms,
                    user_id or "-",
                )
