"""In-app notifications. Other packages call ``notify(...)``; rows are pushed over the WebSocket on commit.

from app.services.notifications import notify
notify(session, None, "campaign.paused", "الحملة متوقفة مؤقتاً", "انقطع اتصال واتساب", "/campaigns/ID")
session.commit()   # the WS event {type: "notification", payload: {...}} is sent after the commit
"""

from __future__ import annotations

import re

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.core.time import now_utc
from app.core.ws import hub
from app.models.identity import User
from app.models.system import Notification
from app.schemas.crm import NotificationOut

# Phone numbers inside Arabic notification texts are wrapped in Unicode isolates (LRI ... PDI) so an RTL UI
# shows «+966 55 123 4567» in the right order. Dates (2026-10-04) are left alone.
LRI, PDI = "\u2066", "\u2069"
_PHONE = re.compile(r"(?<![\w\u2066+])(\+?\d(?:[ \-]?\d){7,14})(?![\w\u2069])")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def isolate_phones(text: str | None) -> str | None:
    """Wrap phone-like numbers (8 to 15 digits, optional + and single spaces/dashes) in LRI/PDI."""

    if not text:
        return text

    def wrap(m: re.Match[str]) -> str:
        value = m.group(1)
        if _DATE.match(value):
            return value
        return f"{LRI}{value}{PDI}"

    return _PHONE.sub(wrap, text)


def notify(
    session: Session,
    user_id: str | None,
    kind: str,
    title: str,
    body: str | None = None,
    link: str | None = None,
) -> list[Notification]:
    """Create a notification for ``user_id`` or, when None, for every active user; broadcast after commit."""

    if user_id is None:
        user_ids = list(session.scalars(select(User.id).where(User.is_active.is_(True))))
    else:
        user_ids = [user_id]
    title = isolate_phones(title) or ""
    body = isolate_phones(body)
    rows = [Notification(user_id=uid, kind=kind, title=title[:300], body=body, link=link) for uid in user_ids]
    session.add_all(rows)
    session.flush()
    for row in rows:
        payload = NotificationOut.model_validate(row).model_dump(mode="json")
        hub.publish_after_commit(session, "notification", payload, user_id=row.user_id)
    return rows


def unread_count(session: Session, user_id: str) -> int:
    return int(
        session.scalar(
            select(func.count(Notification.id)).where(
                Notification.user_id == user_id, Notification.read_at.is_(None)
            )
        )
        or 0
    )


def list_for(session: Session, user_id: str, unread_only: bool, page: int, page_size: int):
    stmt = select(Notification).where(Notification.user_id == user_id)
    if unread_only:
        stmt = stmt.where(Notification.read_at.is_(None))
    total = int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = list(
        session.scalars(
            stmt.order_by(Notification.created_at.desc(), Notification.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
    )
    return rows, total


def mark_read(session: Session, user_id: str, notification_id: str) -> Notification:
    row = session.get(Notification, notification_id)
    if row is None or row.user_id != user_id:
        raise AppError("not_found", "الإشعار غير موجود", 404, {"id": notification_id})
    if row.read_at is None:
        row.read_at = now_utc()
    return row


def mark_all_read(session: Session, user_id: str) -> int:
    result = session.execute(
        update(Notification)
        .where(Notification.user_id == user_id, Notification.read_at.is_(None))
        .values(read_at=now_utc(), updated_at=now_utc())
    )
    return int(result.rowcount or 0)
