"""WebSocket hub: server -> browser events as JSON ``{type, payload, at}``.

Use from async code: ``await hub.broadcast("company.updated", {...})`` / ``await hub.send_to_user(uid, ...)``.
Use from sync code (threadpool, services): ``hub.publish(type, payload, user_id=None)`` (thread-safe, fire and
forget), or ``hub.publish_after_commit(session, type, payload, user_id=None)`` to emit only once the current
database transaction commits (dropped on rollback).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any

from fastapi import WebSocket
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.core.time import now_utc

log = logging.getLogger("app.ws")

PING_INTERVAL_SECONDS = 30.0
_PENDING_KEY = "ws_pending"


def envelope(type_: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"type": type_, "payload": payload or {}, "at": now_utc().isoformat()}


class Hub:
    def __init__(self) -> None:
        self._clients: dict[WebSocket, str] = {}
        self._loop: asyncio.AbstractEventLoop | None = None
        self.ping_interval = PING_INTERVAL_SECONDS

    # -- lifecycle ---------------------------------------------------------------------------------------
    def bind_loop(self, loop: asyncio.AbstractEventLoop | None) -> None:
        self._loop = loop

    @property
    def client_count(self) -> int:
        return len(self._clients)

    def connected_user_ids(self) -> set[str]:
        return set(self._clients.values())

    async def connect(self, ws: WebSocket, user_id: str) -> None:
        self._clients[ws] = user_id

    def disconnect(self, ws: WebSocket) -> None:
        self._clients.pop(ws, None)

    async def close_all(self, code: int = 1001) -> None:
        for ws in list(self._clients):
            with contextlib.suppress(Exception):
                await ws.close(code=code)
        self._clients.clear()

    # -- sending -----------------------------------------------------------------------------------------
    async def _send(self, ws: WebSocket, message: dict[str, Any]) -> None:
        try:
            await ws.send_json(message)
        except Exception:  # client gone: drop it silently
            self.disconnect(ws)

    async def broadcast(self, type_: str, payload: dict[str, Any] | None = None) -> None:
        message = envelope(type_, payload)
        await asyncio.gather(*(self._send(ws, message) for ws in list(self._clients)))

    async def send_to_user(self, user_id: str, type_: str, payload: dict[str, Any] | None = None) -> None:
        message = envelope(type_, payload)
        targets = [ws for ws, uid in list(self._clients.items()) if uid == user_id]
        await asyncio.gather(*(self._send(ws, message) for ws in targets))

    def publish(self, type_: str, payload: dict[str, Any] | None = None, user_id: str | None = None) -> None:
        """Thread-safe fire-and-forget send (broadcast when ``user_id`` is None)."""

        loop = self._loop
        if loop is None or loop.is_closed() or not self._clients:
            return
        coro = (
            self.broadcast(type_, payload) if user_id is None else self.send_to_user(user_id, type_, payload)
        )
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            loop.create_task(coro)
        else:
            try:
                asyncio.run_coroutine_threadsafe(coro, loop)
            except RuntimeError:
                coro.close()

    def publish_after_commit(
        self, session: Session, type_: str, payload: dict[str, Any] | None = None, user_id: str | None = None
    ) -> None:
        session.info.setdefault(_PENDING_KEY, []).append((type_, payload, user_id))


hub = Hub()


@event.listens_for(Session, "after_commit")
def _flush_pending(session: Session) -> None:
    pending = session.info.pop(_PENDING_KEY, None)
    for type_, payload, user_id in pending or ():
        hub.publish(type_, payload, user_id)


@event.listens_for(Session, "after_rollback")
def _drop_pending(session: Session) -> None:
    session.info.pop(_PENDING_KEY, None)
