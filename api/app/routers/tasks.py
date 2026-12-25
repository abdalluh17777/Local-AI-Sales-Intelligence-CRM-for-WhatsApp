"""Tasks: CRUD, filters, complete (recurrence), reopen, snooze, assign, calendar and ICS export."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Query
from fastapi.responses import Response

from app.core.deps import DB, CurrentUser, Paging, RequestCtx, split_multi
from app.core.time import riyadh_today
from app.models.timeline import Task
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.tasks import (
    CalendarOut,
    TaskAssignIn,
    TaskCompleteOut,
    TaskCreateIn,
    TaskOut,
    TaskPatchIn,
    TaskSnoozeIn,
)
from app.services import tasks
from app.services.common import get_or_404

router = APIRouter(prefix="/tasks", tags=["tasks"], responses=ERROR_RESPONSES)


@router.get("", response_model=Page[TaskOut])
def list_tasks(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    assignee_user_id: str | None = None,
    status: Annotated[list[str] | None, Query()] = None,
    kind: Annotated[list[str] | None, Query()] = None,
    company_id: str | None = None,
    contact_id: str | None = None,
    deal_id: str | None = None,
    due_from: datetime | None = None,
    due_to: datetime | None = None,
    overdue: Annotated[bool, Query(description="1 = open tasks whose due time has passed")] = False,
    q: Annotated[str | None, Query(max_length=200)] = None,
) -> Page[TaskOut]:
    """Default order: due time (tasks without one last), then priority."""

    items, total = tasks.list_tasks(
        db,
        paging,
        assignee_user_id=assignee_user_id,
        status=split_multi(status),
        kind=split_multi(kind),
        company_id=company_id,
        contact_id=contact_id,
        deal_id=deal_id,
        due_from=due_from,
        due_to=due_to,
        overdue=overdue,
        q=q,
    )
    return Page[TaskOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.get("/calendar", response_model=CalendarOut)
def calendar(
    db: DB,
    user: CurrentUser,
    from_: Annotated[date | None, Query(alias="from")] = None,
    to: date | None = None,
    assignee_user_id: str | None = None,
    include_done: bool = True,
    company_id: str | None = None,
) -> CalendarOut:
    """Tasks grouped by Asia/Riyadh day (every day of the range is listed); default: this week + 6 days."""

    start = from_ or riyadh_today()
    end = to or (start + timedelta(days=6))
    return tasks.calendar(db, start, end, assignee_user_id, include_done, company_id)


@router.get(
    "/calendar.ics",
    response_class=Response,
    responses={200: {"content": {"text/calendar": {}}, "description": "iCalendar (UTF-8, CRLF)"}},
)
def calendar_ics(db: DB, user: CurrentUser, assignee_user_id: str | None = None) -> Response:
    """Open tasks with a due time as VEVENTs (UTC times, 30 minutes, VALARM for reminders)."""

    body = tasks.ics_export(db, assignee_user_id)
    return Response(
        content=body.encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="salesai-tasks.ics"'},
    )


@router.post("", response_model=TaskOut, status_code=201)
def create_task(body: TaskCreateIn, db: DB, ctx: RequestCtx) -> TaskOut:
    task = tasks.create_task(db, ctx, body)
    db.commit()
    return tasks.to_out(db, task)


@router.get("/{task_id}", response_model=TaskOut)
def get_task(task_id: str, db: DB, user: CurrentUser) -> TaskOut:
    return tasks.to_out(db, get_or_404(db, Task, task_id, "المهمة"))


@router.patch("/{task_id}", response_model=TaskOut)
def update_task(task_id: str, body: TaskPatchIn, db: DB, ctx: RequestCtx) -> TaskOut:
    task, _ = tasks.update_task(db, ctx, task_id, body)
    db.commit()
    return tasks.to_out(db, task)


@router.delete("/{task_id}", status_code=204, response_class=Response)
def delete_task(task_id: str, db: DB, ctx: RequestCtx) -> Response:
    tasks.delete_task(db, ctx, task_id)
    db.commit()
    return Response(status_code=204)


@router.post("/{task_id}/complete", response_model=TaskCompleteOut)
def complete(task_id: str, db: DB, ctx: RequestCtx) -> TaskCompleteOut:
    """Done (+ ``task_done`` activity); a recurring task creates its next occurrence."""

    task, nxt = tasks.complete(db, ctx, task_id)
    db.commit()
    return TaskCompleteOut(task=tasks.to_out(db, task), next_task=tasks.to_out(db, nxt) if nxt else None)


@router.post("/{task_id}/reopen", response_model=TaskOut)
def reopen(task_id: str, db: DB, ctx: RequestCtx) -> TaskOut:
    task = tasks.reopen(db, ctx, task_id)
    db.commit()
    return tasks.to_out(db, task)


@router.post("/{task_id}/snooze", response_model=TaskOut)
def snooze(task_id: str, body: TaskSnoozeIn, db: DB, ctx: RequestCtx) -> TaskOut:
    task = tasks.snooze(db, ctx, task_id, body.until)
    db.commit()
    return tasks.to_out(db, task)


@router.post("/{task_id}/assign", response_model=TaskOut)
def assign(task_id: str, body: TaskAssignIn, db: DB, ctx: RequestCtx) -> TaskOut:
    task = tasks.assign(db, ctx, task_id, body.user_id)
    db.commit()
    return tasks.to_out(db, task)
