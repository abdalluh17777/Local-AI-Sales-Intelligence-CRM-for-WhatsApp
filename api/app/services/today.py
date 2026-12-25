"""The Today screen: KPIs, due/overdue task lanes and the «جديد للتواصل» lane (inbox lanes live in app.wa)."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session

from app.core.time import RIYADH, now_utc
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.deals import Deal
from app.models.timeline import Task
from app.models.whatsapp import Conversation
from app.schemas.tasks import BestChannel, NewToContact, TodayKpis, TodayLanes, TodayOut
from app.services import shifts, tasks
from app.services.wa_eligibility import wa_verified_clause

LANE_LIMIT = 50
NEW_LIMIT = 20
NEW_CLASSES = ("A1", "A2")
CLASS_ORDER = {c: i for i, c in enumerate(("A1", "A2", "B", "C", "E", "X"))}


def _new_to_contact_query() -> Any:
    has_conversation = exists().where(Conversation.company_id == Company.id)
    has_mobile = (
        select(Contact.company_id)
        .join(ContactChannel, ContactChannel.contact_id == Contact.id)
        .where(
            or_(ContactChannel.kind == "mobile", wa_verified_clause()),  # + a 920 / landline confirmed on WA
            Contact.consent_status != "opted_out",
            Contact.company_id.is_not(None),
        )
    )
    return select(Company).where(
        Company.audit_class.in_(NEW_CLASSES),
        Company.is_archived.is_(False),
        Company.lifecycle_stage == "lead",
        ~has_conversation,
        Company.id.in_(has_mobile),
    )


def _best_channels(session: Session, company_ids: list[str]) -> dict[str, ContactChannel]:
    if not company_ids:
        return {}
    rows = session.execute(
        select(Contact.company_id, ContactChannel)
        .join(ContactChannel, ContactChannel.contact_id == Contact.id)
        .where(
            Contact.company_id.in_(company_ids),
            or_(ContactChannel.kind == "mobile", wa_verified_clause()),
            Contact.consent_status != "opted_out",
        )
    )
    best: dict[str, tuple[tuple[int, int, int], ContactChannel]] = {}
    for company_id, ch in rows:
        rank = (
            0 if ch.wa_exists is True else (2 if ch.wa_exists is False else 1),
            0 if ch.is_primary else 1,
            int(ch.created_at.timestamp()),
        )
        if company_id not in best or rank < best[company_id][0]:
            best[company_id] = (rank, ch)
    return {k: v[1] for k, v in best.items()}


BADGES_TTL_SECONDS = 15.0
_badges_cache: dict[str, tuple[float, dict[str, int]]] = {}


def badges(session: Session, *, refresh: bool = False, now: datetime | None = None) -> dict[str, int]:
    """Sidebar counters (cached 15 s per database): open tasks due today, overdue tasks, conversations with
    unread messages, conversations that need the operator (a suspected opt-out waiting for a decision)."""

    import time

    from app.core.config import get_settings

    key = str(get_settings().db_path)
    hit = _badges_cache.get(key)
    if hit is not None and not refresh and time.monotonic() - hit[0] < BADGES_TTL_SECONDS:
        return dict(hit[1])
    now = now or now_utc()
    _, day_end = tasks.today_bounds(now)
    due_stmt = tasks.filtered(status=["open"], due_from=now, due_to=day_end)
    overdue_stmt = tasks.filtered(overdue=True, now=now)
    count = lambda stmt: int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)  # noqa: E731
    value = {
        "today": count(due_stmt),
        "overdue": count(overdue_stmt),
        "inbox_unread": int(
            session.scalar(
                select(func.count(Conversation.id)).where(
                    Conversation.unread_count > 0, Conversation.state != "opted_out"
                )
            )
            or 0
        ),
        "needs_attention": int(
            session.scalar(
                select(func.count(Conversation.id)).where(
                    Conversation.ai_intent_latest == "suspected_opt_out"
                )
            )
            or 0
        ),
    }
    _badges_cache[key] = (time.monotonic(), value)
    return dict(value)


def today(session: Session, now: datetime | None = None) -> TodayOut:
    now = now or now_utc()
    _, day_end = tasks.today_bounds(now)
    due_stmt = tasks.filtered(status=["open"], due_from=now, due_to=day_end).order_by(Task.due_at, Task.id)
    overdue_stmt = tasks.filtered(overdue=True, now=now).order_by(Task.due_at, Task.id)
    due_count = session.scalar(select(func.count()).select_from(due_stmt.order_by(None).subquery())) or 0
    overdue_count = (
        session.scalar(select(func.count()).select_from(overdue_stmt.order_by(None).subquery())) or 0
    )
    due_rows = list(session.scalars(due_stmt.limit(LANE_LIMIT)))
    overdue_rows = list(session.scalars(overdue_stmt.limit(LANE_LIMIT)))

    new_stmt = _new_to_contact_query()
    new_count = session.scalar(select(func.count()).select_from(new_stmt.subquery())) or 0
    candidates = list(session.scalars(new_stmt))
    candidates.sort(
        key=lambda c: (CLASS_ORDER.get(c.audit_class or "", 9), -(c.fit_score or 0), c.name_normalized)
    )
    top = candidates[:NEW_LIMIT]
    channels = _best_channels(session, [c.id for c in top])
    lane_new = []
    for c in top:
        ch = channels.get(c.id)
        if ch is None:
            continue
        lane_new.append(
            NewToContact(
                company_id=c.id,
                name=c.name,
                audit_class=c.audit_class,
                fit_score=c.fit_score,
                city=c.city,
                best_channel=BestChannel(
                    channel_id=ch.id,
                    contact_id=ch.contact_id,
                    value_e164=ch.value_e164,
                    kind=ch.kind,
                    wa_exists=ch.wa_exists,
                ),
            )
        )

    companies_total = (
        session.scalar(select(func.count(Company.id)).where(Company.is_archived.is_(False))) or 0
    )
    open_deals = select(Deal).where(Deal.won_at.is_(None), Deal.lost_at.is_(None))
    deals_open = session.scalar(select(func.count()).select_from(open_deals.subquery())) or 0
    deals_value = session.scalar(
        select(func.coalesce(func.sum(Deal.value_sar), 0.0)).where(
            Deal.won_at.is_(None), Deal.lost_at.is_(None)
        )
    )
    shift = shifts.current_shift(session)
    return TodayOut(
        date=now.astimezone(RIYADH).date(),
        shift=shifts.to_out(shift) if shift else None,
        kpis=TodayKpis(
            due_tasks=int(due_count),
            overdue_tasks=int(overdue_count),
            new_to_contact=int(new_count),
            companies_total=int(companies_total),
            deals_open=int(deals_open),
            deals_value_open_sar=round(float(deals_value or 0), 2),
        ),
        lanes=TodayLanes(
            due_tasks=tasks.tasks_out(session, due_rows, now),
            overdue=tasks.tasks_out(session, overdue_rows, now),
            new_to_contact=lane_new,
        ),
    )
