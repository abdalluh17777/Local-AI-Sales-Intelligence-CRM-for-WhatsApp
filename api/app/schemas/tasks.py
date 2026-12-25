"""Tasks, calendar and the Today screen."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field

from app.models.enums import TaskKind, TaskPriority, TaskStatus
from app.schemas.auth import ShiftOut
from app.schemas.common import ORMModel


def _required_text(value: str) -> str:
    value = " ".join((value or "").split())
    if not value:
        raise ValueError("هذا الحقل مطلوب")
    return value


Recurrence = Literal["daily", "weekly", "monthly", "weekdays"]
Title = Annotated[str, Field(max_length=300), AfterValidator(_required_text)]


class TaskCreateIn(BaseModel):
    title: Title
    description: str | None = Field(default=None, max_length=20000)
    due_at: datetime | None = None
    priority: TaskPriority = TaskPriority.medium
    kind: TaskKind = TaskKind.other
    company_id: str | None = None
    contact_id: str | None = None
    deal_id: str | None = None
    assignee_user_id: str | None = Field(default=None, description="default: the creating user")
    reminder_at: datetime | None = None
    recurrence_rule: Recurrence | None = None


class TaskPatchIn(BaseModel):
    title: Title | None = None
    description: str | None = Field(default=None, max_length=20000)
    due_at: datetime | None = None
    priority: TaskPriority | None = None
    kind: TaskKind | None = None
    status: TaskStatus | None = None
    company_id: str | None = None
    contact_id: str | None = None
    deal_id: str | None = None
    assignee_user_id: str | None = None
    reminder_at: datetime | None = None
    recurrence_rule: Recurrence | None = None


class TaskSnoozeIn(BaseModel):
    until: datetime


class TaskAssignIn(BaseModel):
    user_id: str | None


class TaskOut(ORMModel):
    id: str
    title: str
    description: str | None
    due_at: datetime | None
    priority: str
    status: str
    kind: str
    company_id: str | None
    company_name: str | None = None
    contact_id: str | None
    contact_name: str | None = None
    deal_id: str | None
    assignee_user_id: str | None
    assignee_name: str | None = None
    completed_at: datetime | None
    reminder_at: datetime | None
    recurrence_rule: str | None
    is_overdue: bool = False
    created_at: datetime
    updated_at: datetime
    created_by: str | None


class TaskCompleteOut(BaseModel):
    task: TaskOut
    next_task: TaskOut | None = None


class CalendarDay(BaseModel):
    date: date
    tasks: list[TaskOut]


class CalendarOut(BaseModel):
    from_date: date = Field(alias="from")
    to_date: date = Field(alias="to")
    days: list[CalendarDay]

    model_config = {"populate_by_name": True}


# --------------------------------------------------------------------------------------------------------
# Today
# --------------------------------------------------------------------------------------------------------
class TodayKpis(BaseModel):
    due_tasks: int
    overdue_tasks: int
    new_to_contact: int
    companies_total: int
    deals_open: int
    deals_value_open_sar: float


class BestChannel(BaseModel):
    channel_id: str
    contact_id: str
    value_e164: str | None
    kind: str
    wa_exists: bool | None


class NewToContact(BaseModel):
    company_id: str
    name: str
    audit_class: str | None
    fit_score: float | None
    city: str | None
    best_channel: BestChannel


class TodayLanes(BaseModel):
    due_tasks: list[TaskOut]
    overdue: list[TaskOut]
    new_to_contact: list[NewToContact]


class TodayBadgesOut(BaseModel):
    today: int
    overdue: int
    inbox_unread: int
    needs_attention: int


class TodayOut(BaseModel):
    date: date
    shift: ShiftOut | None
    kpis: TodayKpis
    lanes: TodayLanes
