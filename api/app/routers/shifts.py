"""Shifts: one operator on duty at a time."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.core.deps import DB, CurrentUser, RequestCtx
from app.schemas.auth import CurrentShiftOut, ShiftEndIn, ShiftOut
from app.schemas.common import ERROR_RESPONSES
from app.services import shifts

router = APIRouter(prefix="/shifts", tags=["shifts"], responses=ERROR_RESPONSES)


@router.get("/current", response_model=CurrentShiftOut)
def current(db: DB, user: CurrentUser) -> CurrentShiftOut:
    """The open shift of whoever is on duty (any user), or null."""

    shift = shifts.current_shift(db)
    return CurrentShiftOut(shift=shifts.to_out(shift) if shift else None)


@router.post("/start", response_model=ShiftOut, status_code=201)
def start(db: DB, user: CurrentUser, ctx: RequestCtx) -> ShiftOut:
    shift = shifts.start_shift(db, ctx, user)
    db.commit()
    return shifts.to_out(shift)


@router.post("/{shift_id}/end", response_model=ShiftOut)
def end(shift_id: str, body: ShiftEndIn, db: DB, ctx: RequestCtx) -> ShiftOut:
    shift = shifts.end_shift(db, ctx, shift_id, body.handover_note)
    db.commit()
    return shifts.to_out(shift)


@router.get("", response_model=list[ShiftOut])
def list_shifts(db: DB, user: CurrentUser, limit: Annotated[int, Query(ge=1, le=500)] = 50) -> list[ShiftOut]:
    return [shifts.to_out(s) for s in shifts.list_shifts(db, limit)]
