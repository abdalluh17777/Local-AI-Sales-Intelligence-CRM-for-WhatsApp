"""Audit log viewer (admin only)."""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import func, select

from app.core.deps import DB, AdminCtx
from app.core.errors import AppError
from app.core.time import RIYADH
from app.models.identity import User
from app.models.system import AuditLog
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.crm import AuditOut

router = APIRouter(prefix="/audit", tags=["audit"], responses=ERROR_RESPONSES)


def _riyadh_midnight(day: date) -> datetime:
    return datetime.combine(day, time.min, tzinfo=RIYADH).astimezone(UTC)


@router.get("", response_model=Page[AuditOut])
def list_audit(
    db: DB,
    ctx: AdminCtx,
    entity_type: str | None = None,
    entity_id: str | None = None,
    actor_user_id: str | None = None,
    action: str | None = None,
    date_from: Annotated[
        date | None, Query(alias="from", description="first day (Asia/Riyadh), inclusive")
    ] = None,
    date_to: Annotated[
        date | None, Query(alias="to", description="last day (Asia/Riyadh), inclusive")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    page: Annotated[int, Query(ge=1)] = 1,
) -> Page[AuditOut]:
    if date_from and date_to and date_from > date_to:
        raise AppError("invalid_range", "تاريخ البداية بعد تاريخ النهاية", 422)
    stmt = select(AuditLog)
    if date_from:
        stmt = stmt.where(AuditLog.at >= _riyadh_midnight(date_from))
    if date_to:
        stmt = stmt.where(AuditLog.at < _riyadh_midnight(date_to + timedelta(days=1)))
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
    if entity_id:
        stmt = stmt.where(AuditLog.entity_id == entity_id)
    if actor_user_id:
        stmt = stmt.where(AuditLog.actor_user_id == actor_user_id)
    if action:
        stmt = stmt.where(AuditLog.action.like(action.replace("*", "%")))
    total = int(db.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = list(
        db.scalars(
            stmt.order_by(AuditLog.at.desc(), AuditLog.id.desc()).limit(limit).offset((page - 1) * limit)
        )
    )
    names = dict(db.execute(select(User.id, User.name)).all())
    items = []
    for row in rows:
        item = AuditOut.model_validate(row)
        item.actor_name = names.get(row.actor_user_id) if row.actor_user_id else row.actor_label
        items.append(item)
    return Page[AuditOut](items=items, total=total, page=page, page_size=limit)
