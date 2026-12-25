"""Tasks: CRUD, completion with recurrence, snooze/assign, calendar, iCalendar export and the reminder loop.

Reminder bookkeeping uses the ``notifications`` table as the marker (``tasks`` has no JSON column): a task
is notified only when no ``task.reminder`` notification with ``link = /tasks/<id>`` exists that was created
at or after ``reminder_at`` (same for ``task.overdue`` and ``due_at``). Snoozing moves the timestamps
forward, so the next reminder fires again; repeated runs are idempotent.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from dateutil.relativedelta import relativedelta
from fastapi import FastAPI
from sqlalchemy import case, exists, or_, select
from sqlalchemy.orm import Session

from app import __version__
from app.core import plugins
from app.core.deps import Ctx, PageParams
from app.core.errors import AppError
from app.core.normalize import like_escape
from app.core.time import RIYADH, ensure_utc, now_utc, sunday_based_weekday
from app.core.ws import hub
from app.db.session import write_session
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.identity import User
from app.models.system import Notification
from app.models.timeline import Task
from app.schemas.tasks import CalendarDay, CalendarOut, TaskCreateIn, TaskOut, TaskPatchIn
from app.services import activities, audit
from app.services import settings as settings_service
from app.services.common import apply_sort, get_or_404, paginate
from app.services.notifications import notify

log = logging.getLogger("app.tasks")

TASK_FIELDS = (
    "title",
    "description",
    "due_at",
    "priority",
    "status",
    "kind",
    "company_id",
    "contact_id",
    "deal_id",
    "assignee_user_id",
    "completed_at",
    "reminder_at",
    "recurrence_rule",
)
SORTS = {
    "id": Task.id,
    "due_at": Task.due_at,
    "created_at": Task.created_at,
    "updated_at": Task.updated_at,
    "title": Task.title,
    "status": Task.status,
    "priority": case({"high": 0, "medium": 1, "low": 2}, value=Task.priority, else_=3),
}
RECURRENCES = ("daily", "weekly", "monthly", "weekdays")
REMINDER_INTERVAL_SECONDS = 60.0
PRIORITY_ICS = {"high": 1, "medium": 5, "low": 9}


def task_link(task_id: str) -> str:
    return f"/tasks/{task_id}"


# --------------------------------------------------------------------------------------------------------
# Output
# --------------------------------------------------------------------------------------------------------
def tasks_out(session: Session, rows: list[Task], now: datetime | None = None) -> list[TaskOut]:
    now = now or now_utc()

    def names(col_id: Any, col_name: Any, ids: set[str]) -> dict[str, str]:
        if not ids:
            return {}
        return dict(session.execute(select(col_id, col_name).where(col_id.in_(ids))).all())

    companies = names(Company.id, Company.name, {t.company_id for t in rows if t.company_id})
    contacts = names(Contact.id, Contact.full_name, {t.contact_id for t in rows if t.contact_id})
    users = names(User.id, User.name, {t.assignee_user_id for t in rows if t.assignee_user_id})
    out = []
    for t in rows:
        item = TaskOut.model_validate(t)
        item.company_name = companies.get(t.company_id) if t.company_id else None
        item.contact_name = contacts.get(t.contact_id) if t.contact_id else None
        item.assignee_name = users.get(t.assignee_user_id) if t.assignee_user_id else None
        item.is_overdue = bool(t.status == "open" and t.due_at is not None and t.due_at < now)
        out.append(item)
    return out


def to_out(session: Session, task: Task) -> TaskOut:
    return tasks_out(session, [task])[0]


# --------------------------------------------------------------------------------------------------------
# Validation helpers
# --------------------------------------------------------------------------------------------------------
def _check_assignee(session: Session, user_id: str | None) -> None:
    if user_id is None:
        return
    user = session.get(User, user_id)
    if user is None or not user.is_active:
        raise AppError("invalid_assignee", "المستخدم المكلّف غير موجود أو غير نشط", 422, {"user_id": user_id})


def _check_recurrence(rule: str | None) -> str | None:
    if rule is None:
        return None
    if rule not in RECURRENCES:
        raise AppError("invalid_recurrence", "قاعدة التكرار غير مدعومة", 422, {"allowed": list(RECURRENCES)})
    return rule


def _publish(session: Session, event: str, task: Task) -> None:
    hub.publish_after_commit(
        session,
        event,
        {"id": task.id, "company_id": task.company_id, "assignee_user_id": task.assignee_user_id},
    )


# --------------------------------------------------------------------------------------------------------
# Writes
# --------------------------------------------------------------------------------------------------------
def create_internal(
    session: Session,
    ctx: Ctx | None,
    *,
    title: str,
    kind: str = "other",
    due_at: datetime | None = None,
    company_id: str | None = None,
    contact_id: str | None = None,
    deal_id: str | None = None,
    assignee_user_id: str | None = None,
    description: str | None = None,
    priority: str = "medium",
    reminder_at: datetime | None = None,
    recurrence_rule: str | None = None,
) -> Task:
    company, contact, deal = activities.resolve_refs(session, company_id, contact_id, deal_id)
    _check_assignee(session, assignee_user_id)
    actor = ctx.user_id if ctx else None
    task = Task(
        title=title,
        description=description,
        due_at=ensure_utc(due_at) if due_at else None,
        priority=str(priority),
        status="open",
        kind=str(kind),
        company_id=company.id if company else None,
        contact_id=contact.id if contact else None,
        deal_id=deal.id if deal else None,
        assignee_user_id=assignee_user_id,
        reminder_at=ensure_utc(reminder_at) if reminder_at else None,
        recurrence_rule=_check_recurrence(recurrence_rule),
        created_by=actor,
        updated_by=actor,
    )
    session.add(task)
    session.flush()
    audit.record_ctx(session, ctx, "task.create", "task", task.id, None, audit.snapshot(task, TASK_FIELDS))
    _publish(session, "task.created", task)
    if assignee_user_id and assignee_user_id != actor:
        notify(
            session, assignee_user_id, "task.assigned", f"مهمة جديدة: {task.title}", None, task_link(task.id)
        )
    return task


def create_task(session: Session, ctx: Ctx, data: TaskCreateIn) -> Task:
    return create_internal(
        session,
        ctx,
        title=data.title,
        kind=str(data.kind),
        due_at=data.due_at,
        company_id=data.company_id,
        contact_id=data.contact_id,
        deal_id=data.deal_id,
        assignee_user_id=data.assignee_user_id or ctx.user_id,
        description=data.description,
        priority=str(data.priority),
        reminder_at=data.reminder_at,
        recurrence_rule=data.recurrence_rule,
    )


def update_task(session: Session, ctx: Ctx, task_id: str, data: TaskPatchIn) -> tuple[Task, Task | None]:
    task = get_or_404(session, Task, task_id, "المهمة")
    before = audit.snapshot(task, TASK_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    status = changes.pop("status", None)
    if any(k in changes for k in ("company_id", "contact_id", "deal_id")):
        company, contact, deal = activities.resolve_refs(
            session,
            changes.get("company_id", task.company_id),
            changes.get("contact_id", task.contact_id),
            changes.get("deal_id", task.deal_id),
        )
        task.company_id = company.id if company else None
        task.contact_id = contact.id if contact else None
        task.deal_id = deal.id if deal else None
    if "assignee_user_id" in changes:
        _check_assignee(session, changes["assignee_user_id"])
        task.assignee_user_id = changes["assignee_user_id"]
    if changes.get("title"):
        task.title = changes["title"]
    if "description" in changes:
        task.description = changes["description"]
    for key in ("due_at", "reminder_at"):
        if key in changes:
            setattr(task, key, ensure_utc(changes[key]) if changes[key] else None)
    for key in ("priority", "kind"):
        if changes.get(key) is not None:
            setattr(task, key, str(changes[key]))
    if "recurrence_rule" in changes:
        task.recurrence_rule = _check_recurrence(changes["recurrence_rule"])
    task.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "task.update", "task", task.id, before, audit.snapshot(task, TASK_FIELDS)
    )
    nxt = None
    if status is not None and str(status) != task.status:
        if str(status) == "done":
            task, nxt = complete(session, ctx, task.id)
        elif str(status) == "open":
            task = reopen(session, ctx, task.id)
        else:
            before = audit.snapshot(task, TASK_FIELDS)
            task.status = "cancelled"
            audit.record_change(
                session, ctx, "task.cancel", "task", task.id, before, audit.snapshot(task, TASK_FIELDS)
            )
    _publish(session, "task.updated", task)
    return task, nxt


def delete_task(session: Session, ctx: Ctx, task_id: str) -> None:
    task = get_or_404(session, Task, task_id, "المهمة")
    audit.record_ctx(session, ctx, "task.delete", "task", task.id, audit.snapshot(task, TASK_FIELDS), None)
    session.delete(task)
    _publish(session, "task.deleted", task)


def business_days(session: Session) -> set[int]:
    bh = settings_service.get_setting(session, "business_hours") or {}
    return set(bh.get("days") or [0, 1, 2, 3, 4])


def next_occurrence(base: datetime, rule: str, after: datetime, workdays: set[int] | None = None) -> datetime:
    """Next due moment strictly after ``after``, stepping from ``base`` in Riyadh wall-clock time."""

    workdays = workdays if workdays else {0, 1, 2, 3, 4}
    local = ensure_utc(base).astimezone(RIYADH)
    limit = ensure_utc(after)
    for _ in range(5000):
        if rule == "daily":
            local = local + timedelta(days=1)
        elif rule == "weekly":
            local = local + timedelta(days=7)
        elif rule == "monthly":
            local = local + relativedelta(months=1)
        elif rule == "weekdays":
            local = local + timedelta(days=1)
            while sunday_based_weekday(local) not in workdays:
                local = local + timedelta(days=1)
        else:
            raise AppError("invalid_recurrence", "قاعدة التكرار غير مدعومة", 422)
        # re-anchor to the wall-clock time (DST-proof even though Riyadh has none)
        candidate = datetime.combine(local.date(), local.timetz().replace(tzinfo=None), tzinfo=RIYADH)
        if candidate.astimezone(UTC) > limit:
            return candidate.astimezone(UTC)
    raise AppError("invalid_recurrence", "تعذر حساب الموعد التالي", 422)


def complete(session: Session, ctx: Ctx, task_id: str) -> tuple[Task, Task | None]:
    task = get_or_404(session, Task, task_id, "المهمة")
    if task.status == "done":
        return task, None
    before = audit.snapshot(task, TASK_FIELDS)
    now = now_utc()
    task.status = "done"
    task.completed_at = now
    task.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "task.complete", "task", task.id, before, audit.snapshot(task, TASK_FIELDS)
    )
    activities.log(
        session,
        kind="task_done",
        actor_user_id=ctx.user_id,
        company_id=task.company_id,
        contact_id=task.contact_id,
        deal_id=task.deal_id,
        summary=f"إنجاز مهمة: {task.title}",
        payload={"task_id": task.id, "kind": task.kind},
        ref_table="tasks",
        ref_id=task.id,
    )
    nxt: Task | None = None
    if task.recurrence_rule in RECURRENCES:
        base = task.due_at or now
        due = next_occurrence(base, task.recurrence_rule, now, business_days(session))
        reminder = None
        if task.reminder_at is not None:
            reminder = task.reminder_at + (due - ensure_utc(base))
        nxt = create_internal(
            session,
            ctx,
            title=task.title,
            kind=task.kind,
            due_at=due,
            company_id=task.company_id,
            contact_id=task.contact_id,
            deal_id=task.deal_id,
            assignee_user_id=task.assignee_user_id,
            description=task.description,
            priority=task.priority,
            reminder_at=reminder,
            recurrence_rule=task.recurrence_rule,
        )
    _publish(session, "task.updated", task)
    return task, nxt


def reopen(session: Session, ctx: Ctx, task_id: str) -> Task:
    task = get_or_404(session, Task, task_id, "المهمة")
    if task.status == "open":
        return task
    before = audit.snapshot(task, TASK_FIELDS)
    task.status = "open"
    task.completed_at = None
    task.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "task.reopen", "task", task.id, before, audit.snapshot(task, TASK_FIELDS)
    )
    _publish(session, "task.updated", task)
    return task


def snooze(session: Session, ctx: Ctx, task_id: str, until: datetime) -> Task:
    """Postpone: the reminder moves to ``until`` and the due time too when it was earlier."""

    task = get_or_404(session, Task, task_id, "المهمة")
    if task.status != "open":
        raise AppError("task_not_open", "لا يمكن تأجيل مهمة غير مفتوحة", 409)
    until = ensure_utc(until)
    before = audit.snapshot(task, TASK_FIELDS)
    task.reminder_at = until
    if task.due_at is None or task.due_at < until:
        task.due_at = until
    task.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "task.snooze", "task", task.id, before, audit.snapshot(task, TASK_FIELDS)
    )
    _publish(session, "task.updated", task)
    return task


def assign(session: Session, ctx: Ctx, task_id: str, user_id: str | None) -> Task:
    task = get_or_404(session, Task, task_id, "المهمة")
    _check_assignee(session, user_id)
    before = audit.snapshot(task, TASK_FIELDS)
    task.assignee_user_id = user_id
    task.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "task.assign", "task", task.id, before, audit.snapshot(task, TASK_FIELDS)
    )
    if user_id and user_id != ctx.user_id and before.get("assignee_user_id") != user_id:
        notify(session, user_id, "task.assigned", f"مهمة مسندة إليك: {task.title}", None, task_link(task.id))
    _publish(session, "task.updated", task)
    return task


# --------------------------------------------------------------------------------------------------------
# Listing and calendar
# --------------------------------------------------------------------------------------------------------
def filtered(
    *,
    assignee_user_id: str | None = None,
    status: list[str] | None = None,
    kind: list[str] | None = None,
    company_id: str | None = None,
    contact_id: str | None = None,
    deal_id: str | None = None,
    due_from: datetime | None = None,
    due_to: datetime | None = None,
    overdue: bool = False,
    q: str | None = None,
    now: datetime | None = None,
) -> Any:
    stmt = select(Task)
    if assignee_user_id:
        stmt = stmt.where(Task.assignee_user_id == assignee_user_id)
    if status:
        stmt = stmt.where(Task.status.in_(status))
    if kind:
        stmt = stmt.where(Task.kind.in_(kind))
    if company_id:
        stmt = stmt.where(Task.company_id == company_id)
    if contact_id:
        stmt = stmt.where(Task.contact_id == contact_id)
    if deal_id:
        stmt = stmt.where(Task.deal_id == deal_id)
    if due_from:
        stmt = stmt.where(Task.due_at >= ensure_utc(due_from))
    if due_to:
        stmt = stmt.where(Task.due_at < ensure_utc(due_to))
    if overdue:
        stmt = stmt.where(Task.status == "open", Task.due_at.is_not(None), Task.due_at < (now or now_utc()))
    if q:
        pattern = "%" + like_escape(q.strip()) + "%"
        stmt = stmt.where(
            or_(Task.title.like(pattern, escape="\\"), Task.description.like(pattern, escape="\\"))
        )
    return stmt


def list_tasks(session: Session, paging: PageParams, **filters: Any) -> tuple[list[TaskOut], int]:
    stmt = filtered(**filters)
    if paging.sort:
        stmt = apply_sort(stmt, paging.sort, SORTS, "due_at")
    else:  # due first (no due date last), then priority
        stmt = stmt.order_by(Task.due_at.is_(None), Task.due_at, SORTS["priority"], Task.created_at, Task.id)
    rows, total = paginate(session, stmt, paging.page, paging.page_size)
    return tasks_out(session, rows), total


def riyadh_day_bounds(day: date) -> tuple[datetime, datetime]:
    start = datetime.combine(day, time.min, tzinfo=RIYADH).astimezone(UTC)
    return start, start + timedelta(days=1)


def calendar(
    session: Session,
    start: date,
    end: date,
    assignee_user_id: str | None = None,
    include_done: bool = True,
    company_id: str | None = None,
) -> CalendarOut:
    if end < start:
        raise AppError("invalid_range", "تاريخ النهاية قبل تاريخ البداية", 422)
    if (end - start).days > 366:
        raise AppError("invalid_range", "المدى أطول من سنة", 422)
    lo, _ = riyadh_day_bounds(start)
    _, hi = riyadh_day_bounds(end)
    statuses = ["open", "done"] if include_done else ["open"]
    stmt = filtered(
        assignee_user_id=assignee_user_id, status=statuses, due_from=lo, due_to=hi, company_id=company_id
    ).order_by(Task.due_at, Task.id)
    rows = list(session.scalars(stmt))
    outs = tasks_out(session, rows)
    by_day: dict[date, list[TaskOut]] = {}
    for t, o in zip(rows, outs, strict=True):
        assert t.due_at is not None
        by_day.setdefault(t.due_at.astimezone(RIYADH).date(), []).append(o)
    days = []
    d = start
    while d <= end:
        days.append(CalendarDay(date=d, tasks=by_day.get(d, [])))
        d += timedelta(days=1)
    return CalendarOut(from_date=start, to_date=end, days=days)


# --------------------------------------------------------------------------------------------------------
# iCalendar
# --------------------------------------------------------------------------------------------------------
def ics_escape(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


def ics_fold(line: str, limit: int = 75) -> str:
    """Fold at 75 octets (RFC 5545 3.1) without splitting a UTF-8 sequence."""

    parts: list[str] = []
    current, size = "", 0
    for ch in line:
        width = len(ch.encode("utf-8"))
        if size + width > limit:
            parts.append(current)
            current, size = " " + ch, 1 + width
        else:
            current += ch
            size += width
    parts.append(current)
    return "\r\n".join(parts)


def ics_time(dt: datetime) -> str:
    return ensure_utc(dt).strftime("%Y%m%dT%H%M%SZ")


def ics_export(session: Session, assignee_user_id: str | None = None) -> str:
    rows = list(
        session.scalars(
            filtered(assignee_user_id=assignee_user_id, status=["open"])
            .where(Task.due_at.is_not(None))
            .order_by(Task.due_at, Task.id)
        )
    )
    outs = {o.id: o for o in tasks_out(session, rows)}
    stamp = ics_time(now_utc())
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        f"PRODID:-//AI Sales CRM//AI Sales CRM {__version__}//AR",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:" + ics_escape("مهام معمار"),
    ]
    for t in rows:
        assert t.due_at is not None
        o = outs[t.id]
        desc_bits = [t.description or ""]
        if o.company_name:
            desc_bits.append(f"الشركة: {o.company_name}")
        if o.contact_name:
            desc_bits.append(f"جهة الاتصال: {o.contact_name}")
        description = "\n".join(b for b in desc_bits if b)
        lines += [
            "BEGIN:VEVENT",
            f"UID:{t.id}@salesai",
            f"DTSTAMP:{stamp}",
            f"DTSTART:{ics_time(t.due_at)}",
            f"DTEND:{ics_time(t.due_at + timedelta(minutes=30))}",
            "SUMMARY:" + ics_escape(t.title),
            f"PRIORITY:{PRIORITY_ICS.get(t.priority, 5)}",
            f"CATEGORIES:{ics_escape(t.kind)}",
            "STATUS:CONFIRMED",
            f"LAST-MODIFIED:{ics_time(t.updated_at)}",
        ]
        if description:
            lines.append("DESCRIPTION:" + ics_escape(description))
        if t.reminder_at is not None:
            lines += [
                "BEGIN:VALARM",
                "ACTION:DISPLAY",
                "DESCRIPTION:" + ics_escape(t.title),
                f"TRIGGER;VALUE=DATE-TIME:{ics_time(t.reminder_at)}",
                "END:VALARM",
            ]
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return "\r\n".join(ics_fold(line) for line in lines) + "\r\n"


# --------------------------------------------------------------------------------------------------------
# Reminders (background, every 60 s)
# --------------------------------------------------------------------------------------------------------
def _marker_exists(session: Session, kind: str, task_id: str, since: datetime) -> bool:
    return bool(
        session.scalar(
            select(
                exists().where(
                    Notification.kind == kind,
                    Notification.link == task_link(task_id),
                    Notification.created_at >= since,
                )
            )
        )
    )


def run_reminders(session: Session, now: datetime | None = None) -> dict[str, int]:
    """Notify assignees of reached reminders and newly overdue tasks (each once). Caller commits."""

    now = now or now_utc()
    counts = {"reminders": 0, "overdue": 0}
    due_reminders = session.scalars(
        select(Task)
        .where(Task.status == "open", Task.reminder_at.is_not(None), Task.reminder_at <= now)
        .order_by(Task.reminder_at)
        .limit(500)
    )
    for task in list(due_reminders):
        assert task.reminder_at is not None
        if _marker_exists(session, "task.reminder", task.id, task.reminder_at):
            continue
        notify(
            session,
            task.assignee_user_id,
            "task.reminder",
            f"تذكير: {task.title}",
            _task_body(session, task),
            task_link(task.id),
        )
        counts["reminders"] += 1
    overdue = session.scalars(
        select(Task)
        .where(Task.status == "open", Task.due_at.is_not(None), Task.due_at < now)
        .order_by(Task.due_at)
        .limit(500)
    )
    for task in list(overdue):
        assert task.due_at is not None
        if _marker_exists(session, "task.overdue", task.id, task.due_at):
            continue
        notify(
            session,
            task.assignee_user_id,
            "task.overdue",
            f"مهمة متأخرة: {task.title}",
            _task_body(session, task),
            task_link(task.id),
        )
        counts["overdue"] += 1
    return counts


def _task_body(session: Session, task: Task) -> str | None:
    bits = []
    if task.company_id:
        company = session.get(Company, task.company_id)
        if company:
            bits.append(company.name)
    if task.due_at:
        bits.append("الموعد " + task.due_at.astimezone(RIYADH).strftime("%Y-%m-%d %H:%M"))
    return " — ".join(bits) or None


def _reminder_job() -> None:
    with write_session() as session:
        counts = run_reminders(session)
    if counts["reminders"] or counts["overdue"]:
        log.info("task notifications sent: %s", counts)


async def _reminder_loop(interval: float) -> None:
    while True:
        await asyncio.sleep(interval)
        try:
            await asyncio.to_thread(_reminder_job)
        except Exception:  # keep the loop alive
            log.exception("task reminder run failed")


@plugins.on_startup
async def _start_reminders(app: FastAPI) -> None:
    tasks = getattr(app.state, "background_tasks", None)
    if tasks is None:
        tasks = app.state.background_tasks = []
    tasks.append(asyncio.create_task(_reminder_loop(REMINDER_INTERVAL_SECONDS), name="task-reminders"))


@plugins.on_shutdown
async def _stop_background(app: FastAPI) -> None:
    """Cancels every background loop started on this app (task reminders, nightly backups)."""

    tasks = getattr(app.state, "background_tasks", None) or []
    for task in tasks:
        task.cancel()
    for task in tasks:
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await task
    tasks.clear()


def today_bounds(now: datetime | None = None) -> tuple[datetime, datetime]:
    """UTC start/end of the current Asia/Riyadh day."""

    return riyadh_day_bounds((now or now_utc()).astimezone(RIYADH).date())
