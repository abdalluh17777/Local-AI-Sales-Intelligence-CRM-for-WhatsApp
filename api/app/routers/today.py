"""The Today screen (inbox lanes are served by app.wa at /api/today/inbox)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.core.deps import DB, CurrentUser
from app.schemas.common import ERROR_RESPONSES
from app.schemas.tasks import TodayBadgesOut, TodayOut
from app.services import today as today_service

router = APIRouter(prefix="/today", tags=["today"], responses=ERROR_RESPONSES)


@router.get("", response_model=TodayOut)
def get_today(db: DB, user: CurrentUser) -> TodayOut:
    """KPIs, due/overdue tasks and «جديد للتواصل» (A1 then A2 leads with a mobile, no conversation)."""

    return today_service.today(db)


@router.get("/badges", response_model=TodayBadgesOut)
def get_badges(
    db: DB,
    user: CurrentUser,
    refresh: Annotated[bool, Query(description="1 = skip the 15 s cache")] = False,
) -> dict[str, int]:
    """Sidebar badges: ``today`` (open tasks due today), ``overdue``, ``inbox_unread`` (conversations with
    unread messages), ``needs_attention`` (suspected opt-outs waiting for the operator). Cached 15 s."""

    return today_service.badges(db, refresh=refresh)
