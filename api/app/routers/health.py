"""Unauthenticated health endpoint at ``/health`` and ``/api/health`` (the launcher polls it)."""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import text

from app import __version__
from app.core import plugins
from app.core.health import registry
from app.core.time import now_utc
from app.db.session import get_engine

INTERNAL = True  # mounted at the root, not under /api

router = APIRouter(tags=["health"])


class HealthOut(BaseModel):
    status: str
    version: str
    time: datetime
    db: str
    components: dict[str, dict[str, Any]]


def _check_db() -> str:
    try:
        with get_engine().connect() as conn:
            conn.execute(text("SELECT 1"))
        return "ok"
    except Exception:  # noqa: BLE001
        return "error"


async def _health() -> HealthOut:
    try:
        db = await asyncio.wait_for(asyncio.to_thread(_check_db), 0.3)
    except TimeoutError:
        db = "error"
    components = await registry.snapshot()
    for name, error in plugins.load_errors.items():
        components[name] = {"status": "error", "error": error}
    return HealthOut(
        status="ok" if db == "ok" else "degraded",
        version=__version__,
        time=now_utc(),
        db=db,
        components=components,
    )


@router.get("/health", response_model=HealthOut)
async def health() -> HealthOut:
    return await _health()


@router.get("/api/health", response_model=HealthOut)
async def api_health() -> HealthOut:
    return await _health()
