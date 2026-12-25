"""Shifts: one operator works at a time; starting a shift auto-closes anyone else's open shift."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import conflict, forbidden
from app.core.time import now_utc
from app.core.ws import hub
from app.models.identity import Shift, User
from app.schemas.auth import ShiftOut
from app.services import audit
from app.services.common import get_or_404

AUTO_CLOSE_NOTE = "أُغلقت تلقائياً عند بدء وردية جديدة"
SHIFT_FIELDS = ("user_id", "started_at", "ended_at", "handover_note")


def to_out(shift: Shift) -> ShiftOut:
    return ShiftOut(
        id=shift.id,
        user_id=shift.user_id,
        user_name=shift.user.name if shift.user else "",
        started_at=shift.started_at,
        ended_at=shift.ended_at,
        handover_note=shift.handover_note,
        ai_summary_json=shift.ai_summary_json,
    )


def open_shift_for(session: Session, user_id: str) -> Shift | None:
    return session.scalar(
        select(Shift)
        .where(Shift.user_id == user_id, Shift.ended_at.is_(None))
        .order_by(Shift.started_at.desc())
    )


def current_shift(session: Session) -> Shift | None:
    """The open shift of whoever is on duty (newest when, unusually, several are open)."""

    return session.scalar(select(Shift).where(Shift.ended_at.is_(None)).order_by(Shift.started_at.desc()))


def start_shift(session: Session, ctx: Ctx, user: User) -> Shift:
    if open_shift_for(session, user.id) is not None:
        raise conflict("shift_open", "لديك وردية مفتوحة بالفعل")
    now = now_utc()
    for other in session.scalars(select(Shift).where(Shift.ended_at.is_(None), Shift.user_id != user.id)):
        before = audit.snapshot(other, SHIFT_FIELDS)
        other.ended_at = now
        other.handover_note = AUTO_CLOSE_NOTE
        other.updated_by = user.id
        audit.record_change(
            session, ctx, "shift.auto_close", "shift", other.id, before, audit.snapshot(other, SHIFT_FIELDS)
        )
    shift = Shift(user_id=user.id, started_at=now, created_by=user.id, updated_by=user.id)
    shift.user = user
    session.add(shift)
    session.flush()
    audit.record_ctx(
        session, ctx, "shift.start", "shift", shift.id, None, audit.snapshot(shift, SHIFT_FIELDS)
    )
    hub.publish_after_commit(
        session, "shift.started", {"shift_id": shift.id, "user_id": user.id, "user_name": user.name}
    )
    return shift


def end_shift(session: Session, ctx: Ctx, shift_id: str, handover_note: str | None) -> Shift:
    shift = get_or_404(session, Shift, shift_id, "الوردية")
    if shift.user_id != ctx.user_id and not ctx.is_admin:
        raise forbidden("لا يمكنك إنهاء وردية مستخدم آخر")
    if shift.ended_at is not None:
        raise conflict("shift_closed", "الوردية منتهية بالفعل")
    before = audit.snapshot(shift, SHIFT_FIELDS)
    shift.ended_at = now_utc()
    shift.handover_note = (handover_note or "").strip() or None
    shift.updated_by = ctx.user_id
    audit.record_change(
        session, ctx, "shift.end", "shift", shift.id, before, audit.snapshot(shift, SHIFT_FIELDS)
    )
    hub.publish_after_commit(session, "shift.ended", {"shift_id": shift.id, "user_id": shift.user_id})
    return shift


def list_shifts(session: Session, limit: int = 50) -> list[Shift]:
    return list(
        session.scalars(select(Shift).order_by(Shift.started_at.desc(), Shift.id.desc()).limit(limit))
    )
