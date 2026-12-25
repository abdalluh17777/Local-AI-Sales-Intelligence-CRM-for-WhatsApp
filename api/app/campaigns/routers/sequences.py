"""Sequences (``/api/sequences``) and enrollments (``/api/enrollments``)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Query
from fastapi.responses import Response

from app.campaigns import sequences
from app.campaigns.schemas import (
    EnrollIn,
    EnrollmentOut,
    EnrollmentPage,
    EnrollOut,
    SequenceCreateIn,
    SequenceOut,
    SequencePatchIn,
)
from app.core.deps import DB, CurrentUser, Paging, RequestCtx, split_multi
from app.schemas.common import ERROR_RESPONSES

router = APIRouter(tags=["sequences"], responses=ERROR_RESPONSES)


@router.get("/sequences", response_model=list[SequenceOut])
def list_sequences(db: DB, user: CurrentUser) -> list[dict[str, Any]]:
    return [sequences.sequence_dict(db, s) for s in sequences.list_sequences(db)]


@router.post("/sequences", response_model=SequenceOut, status_code=201)
def create_sequence(body: SequenceCreateIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    seq = sequences.create_sequence(db, ctx, body.model_dump())
    db.commit()
    return sequences.sequence_dict(db, seq)


@router.get("/sequences/{sequence_id}", response_model=SequenceOut)
def get_sequence(sequence_id: str, db: DB, user: CurrentUser) -> dict[str, Any]:
    return sequences.sequence_dict(db, sequences.get_sequence(db, sequence_id))


@router.patch("/sequences/{sequence_id}", response_model=SequenceOut)
def update_sequence(sequence_id: str, body: SequencePatchIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    seq = sequences.update_sequence(db, ctx, sequence_id, body.model_dump(exclude_unset=True))
    db.commit()
    return sequences.sequence_dict(db, seq)


@router.delete("/sequences/{sequence_id}", status_code=204, response_class=Response)
def delete_sequence(sequence_id: str, db: DB, ctx: RequestCtx) -> Response:
    sequences.delete_sequence(db, ctx, sequence_id)
    db.commit()
    return Response(status_code=204)


@router.post("/sequences/{sequence_id}/enroll", response_model=EnrollOut)
def enroll(sequence_id: str, body: EnrollIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    """Enroll companies (channel picked like a campaign audience) or a campaign's recipients."""

    result = sequences.enroll(db, ctx, sequence_id, body.model_dump())
    db.commit()
    return result


@router.get("/enrollments", response_model=EnrollmentPage)
def list_enrollments(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    sequence_id: str | None = None,
    state: Annotated[list[str] | None, Query()] = None,
) -> dict[str, Any]:
    rows, total = sequences.list_enrollments(
        db, sequence_id, split_multi(state), paging.page, paging.page_size
    )
    return {
        "items": [sequences.enrollment_dict(db, e) for e in rows],
        "total": total,
        "page": paging.page,
        "page_size": paging.page_size,
    }


@router.post("/enrollments/{enrollment_id}/stop", response_model=EnrollmentOut)
def stop_enrollment(enrollment_id: str, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    e = sequences.stop_enrollment(db, ctx, enrollment_id)
    db.commit()
    return sequences.enrollment_dict(db, e)
