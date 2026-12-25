"""WebSocket endpoint ``/api/ws``: authenticated by the session cookie, JSON ``{type, payload, at}``.

The first message is ``{"type": "hello", "payload": {"user_id": ...}}``; the server sends ``{"type": "ping"}``
every 30 s. Closes with 4401 when the cookie is missing/invalid and 4403 for a foreign Origin.
"""

from __future__ import annotations

import asyncio
import contextlib
from urllib.parse import urlsplit

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.concurrency import run_in_threadpool

from app.core.security import COOKIE_NAME
from app.core.ws import envelope, hub
from app.db.session import read_session

router = APIRouter(tags=["realtime"])

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


def _origin_allowed(ws: WebSocket) -> bool:
    origin = ws.headers.get("origin")
    if not origin:
        return True
    parts = urlsplit(origin)
    host = ws.headers.get("host", "")
    return parts.netloc == host or (parts.hostname or "") in LOCAL_HOSTS


def _resolve_user(ws: WebSocket) -> str | None:
    manager = ws.app.state.sessions
    with read_session() as db:
        resolved = manager.resolve(db, ws.cookies.get(COOKIE_NAME))
        return resolved[0].id if resolved else None


@router.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    if not _origin_allowed(ws):
        await ws.close(code=4403)
        return
    user_id = await run_in_threadpool(_resolve_user, ws)
    if user_id is None:
        await ws.close(code=4401)
        return
    await hub.connect(ws, user_id)

    async def heartbeat() -> None:
        while True:
            await asyncio.sleep(hub.ping_interval)
            await ws.send_json(envelope("ping"))

    pinger = asyncio.create_task(heartbeat())
    try:
        await ws.send_json(envelope("hello", {"user_id": user_id}))
        while True:
            message = await ws.receive_text()
            if message == "ping":
                await ws.send_json(envelope("pong"))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        pinger.cancel()
        with contextlib.suppress(BaseException):
            await pinger
        hub.disconnect(ws)
