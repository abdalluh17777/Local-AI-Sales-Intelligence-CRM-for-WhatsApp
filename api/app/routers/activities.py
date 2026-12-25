"""Timeline: list activities, log calls/e-mails/meetings/notes."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.core.deps import DB, CurrentUser, Paging, RequestCtx, split_multi
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.timeline import ActivityCreatedOut, ActivityCreateIn, ActivityOut
from app.services import activities

router = APIRouter(prefix="/activities", tags=["timeline"], responses=ERROR_RESPONSES)


@router.get("", response_model=Page[ActivityOut])
def list_activities(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    company_id: str | None = None,
    contact_id: str | None = None,
    deal_id: str | None = None,
    kind: Annotated[list[str] | None, Query()] = None,
) -> Page[ActivityOut]:
    """Newest first, with the actor's name."""

    items, total = activities.list_activities(
        db, paging, company_id=company_id, contact_id=contact_id, deal_id=deal_id, kind=split_multi(kind)
    )
    return Page[ActivityOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.post("", response_model=ActivityCreatedOut, status_code=201)
def create_activity(body: ActivityCreateIn, db: DB, ctx: RequestCtx) -> ActivityCreatedOut:
    """Log a call/e-mail/meeting/note. ``payload_json.next_followup_at`` also creates a follow-up task for the
    actor; a call/e-mail/meeting stamps ``CompanyOut.last_contact_at`` (``research_json._last_contact_at``)
    and moves a lead to contacted."""

    row, task_id = activities.create_manual(db, ctx, body)
    db.commit()
    return ActivityCreatedOut(activity=activities.activities_out(db, [row])[0], followup_task_id=task_id)
