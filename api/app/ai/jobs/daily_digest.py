"""``daily_digest``: the start-of-shift digest of one operator for one day (cached in ``ai_jobs``)."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai.jobs.base import Checked, JobSpec, Prepared, clean_text, fence, finish_prep, text_flags, unique
from app.ai.jobs.shift_summary import company_names, fmt, waiting_conversations
from app.ai.validation import Evidence
from app.core.time import RIYADH, riyadh_today
from app.models.ai import AiSuggestion
from app.models.campaigns import ScheduledSend
from app.models.identity import Shift, User
from app.models.timeline import Task
from app.models.whatsapp import Message


def day_bounds(day: Any) -> tuple[datetime, datetime]:
    start = datetime.combine(day, time(0, 0), tzinfo=RIYADH).astimezone(UTC)
    return start, start + timedelta(days=1)


class DailyDigest(JobSpec):
    kind = "daily_digest"
    creative = False

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        user_id = inputs.get("user_id") or actor_user_id
        day = inputs.get("day") or riyadh_today().isoformat()
        day_d = datetime.fromisoformat(day).date()
        t0, t1 = day_bounds(day_d)
        y0 = t0 - timedelta(days=1)
        user = session.get(User, user_id) if user_id else None
        lines = [f"المشغل: {user.name if user else '-'}", f"اليوم: {day}"]

        waiting = waiting_conversations(session)
        names = company_names(session, {c.company_id for c in waiting})
        lines.append(f"ردود تنتظر: {len(waiting)}")
        for c in waiting:
            lines.append(
                f"- {names.get(c.company_id or '', c.wa_jid)} منذ {fmt(c.last_inbound_at)}"
                + (f" (النية: {c.ai_intent_latest})" if c.ai_intent_latest else "")
            )
        open_tasks = select(Task).where(Task.status == "open", Task.due_at.is_not(None))
        if user_id:
            open_tasks = open_tasks.where(
                (Task.assignee_user_id == user_id) | (Task.assignee_user_id.is_(None))
            )
        today_tasks = list(session.scalars(open_tasks.where(Task.due_at >= t0, Task.due_at < t1).limit(10)))
        overdue = list(session.scalars(open_tasks.where(Task.due_at < t0).order_by(Task.due_at).limit(10)))
        tnames = company_names(session, {t.company_id for t in today_tasks + overdue})
        lines.append(f"متابعات اليوم: {len(today_tasks)}")
        lines += [f"- {t.title} {tnames.get(t.company_id or '', '')} ({fmt(t.due_at)})" for t in today_tasks]
        lines.append(f"متأخرة: {len(overdue)}")
        lines += [
            f"- {t.title} {tnames.get(t.company_id or '', '')} (كان موعدها {fmt(t.due_at)})" for t in overdue
        ]

        def count_messages(direction: str, a: datetime, b: datetime, campaign: bool = False) -> int:
            stmt = select(func.count(Message.id)).where(
                Message.direction == direction, Message.occurred_at >= a, Message.occurred_at < b
            )
            if campaign:
                stmt = stmt.where(Message.campaign_id.is_not(None))
            return int(session.scalar(stmt) or 0)

        lines.append(
            f"أمس: واردة {count_messages('inbound', y0, t0)}، صادرة {count_messages('outbound', y0, t0)}"
            f" (منها حملات {count_messages('outbound', y0, t0, True)})"
        )
        done_yesterday = (
            session.scalar(select(func.count(Task.id)).where(Task.completed_at >= y0, Task.completed_at < t0))
            or 0
        )
        lines.append(f"مهام أُنجزت أمس: {done_yesterday}")
        scheduled = (
            session.scalar(
                select(func.count(ScheduledSend.id)).where(
                    ScheduledSend.status == "pending", ScheduledSend.send_at >= t0, ScheduledSend.send_at < t1
                )
            )
            or 0
        )
        lines.append(f"رسائل مجدولة اليوم: {scheduled}")
        pending_ai = (
            session.scalar(select(func.count(AiSuggestion.id)).where(AiSuggestion.decision == "pending")) or 0
        )
        lines.append(f"اقتراحات ذكاء اصطناعي معلقة: {pending_ai}")
        last = session.scalars(
            select(Shift).where(Shift.ended_at.is_not(None)).order_by(Shift.ended_at.desc()).limit(1)
        ).first()
        if last is not None:
            lines.append(f"الوردية السابقة: {last.user.name if last.user else ''} انتهت {fmt(last.ended_at)}")
            if last.handover_note:
                lines.append(f"ملاحظة التسليم: {last.handover_note}")
            handover = (last.ai_summary_json or {}).get("handover_text") if last.ai_summary_json else None
            if handover:
                lines.append(f"ملخص التسليم: {handover}")
        data = "\n".join(lines)
        return finish_prep(
            Prepared(
                self.kind,
                fence("DIGEST DATA", data),
                None,
                refs={"user_id": user_id, "day": day},
                inputs={"user_id": user_id, "day": day},
                ctx={"data": data},
                evidence=Evidence(data),
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        digest = clean_text(output.get("digest_md"))
        flags = text_flags(digest, prep, max_len=1800)
        result = {"digest_md": digest, "flags": unique(flags)}
        return Checked(result, result["flags"])
