"""The signed-in user's notifications."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.core.deps import DB, CurrentUser
from app.schemas.common import ERROR_RESPONSES, CountOut
from app.schemas.crm import NotificationOut, NotificationPage
from app.services import notifications

router = APIRouter(prefix="/notifications", tags=["notifications"], responses=ERROR_RESPONSES)


@router.get("", response_model=NotificationPage)
def list_notifications(
    db: DB,
    user: CurrentUser,
    unread: Annotated[bool, Query(description="1 = unread only")] = False,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> NotificationPage:
    rows, total = notifications.list_for(db, user.id, unread, page, page_size)
    return NotificationPage(
        items=[NotificationOut.model_validate(r) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
        unread_count=notifications.unread_count(db, user.id),
    )


@router.post("/read-all", response_model=CountOut)
def read_all(db: DB, user: CurrentUser) -> CountOut:
    count = notifications.mark_all_read(db, user.id)
    db.commit()
    return CountOut(count=count)


@router.post("/{notification_id}/read", response_model=NotificationOut)
def read_one(notification_id: str, db: DB, user: CurrentUser) -> NotificationOut:
    row = notifications.mark_read(db, user.id, notification_id)
    db.commit()
    return NotificationOut.model_validate(row)
