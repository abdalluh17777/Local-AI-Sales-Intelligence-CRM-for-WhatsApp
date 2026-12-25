"""Settings: read by anyone signed in, written by admins (validated per key)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from app.core.deps import DB, AdminCtx, CurrentUser
from app.schemas.common import ERROR_RESPONSES
from app.schemas.settings import SettingValueIn
from app.services import settings as settings_service

router = APIRouter(prefix="/settings", tags=["settings"], responses=ERROR_RESPONSES)


@router.get("", response_model=dict[str, Any])
def get_all(db: DB, user: CurrentUser) -> dict[str, Any]:
    return settings_service.all_settings(db)


@router.put("/{key}", response_model=dict[str, Any])
def put_setting(key: str, body: SettingValueIn, db: DB, ctx: AdminCtx) -> dict[str, Any]:
    """Replace a setting. Object-valued settings are merged over the current value, then validated."""

    value = settings_service.set_setting(db, ctx, key, body.value)
    db.commit()
    return {"key": key, "value": value}
