"""``shift_summary``: the AI handover of one shift (stored in ``shifts.ai_summary_json``)."""

from __future__ import annotations

from collections import Counter
from datetime import timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai.jobs.base import Checked, JobSpec, Prepared, clean_text, fence, finish_prep, text_flags, unique
from app.ai.validation import Evidence
from app.core.errors import AppError
from app.core.time import now_utc, to_riyadh
from app.models.ai import AiSuggestion
from app.models.companies import Company
from app.models.identity import Shift
from app.models.system import AuditLog
from app.models.timeline import Activity, Task
from app.models.whatsapp import Conversation, Message
from app.services import audit


def fmt(dt: Any) -> str:
    return to_riyadh(dt).strftime("%Y-%m-%d %H:%M") if dt else "-"


def company_names(session: Session, ids: set[str | None]) -> dict[str, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return dict(session.execute(select(Company.id, Company.name).where(Company.id.in_(ids))).all())


def waiting_conversations(session: Session, limit: int = 10) -> list[Conversation]:
    return list(
        session.scalars(
            select(Conversation)
            .where(Conversation.state == "replied")
            .order_by(Conversation.last_inbound_at.desc())
            .limit(limit)
        )
    )


class ShiftSummary(JobSpec):
    kind = "shift_summary"
    creative = False

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        shift = session.get(Shift, inputs.get("shift_id"))
        if shift is None:
            raise AppError("not_found", "الوردية غير موجودة", 404, {"id": inputs.get("shift_id")})
        start, end = shift.started_at, shift.ended_at or now_utc()
        uid = shift.user_id
        lines = [
            f"المشغل: {shift.user.name if shift.user else uid}",
            f"البداية: {fmt(start)}، النهاية: {fmt(shift.ended_at) if shift.ended_at else 'ما زالت مفتوحة'}",
        ]
        actions = Counter(
            dict(
                session.execute(
                    select(AuditLog.action, func.count(AuditLog.id))
                    .where(AuditLog.actor_user_id == uid, AuditLog.at >= start, AuditLog.at <= end)
                    .group_by(AuditLog.action)
                ).all()
            )
        )
        if actions:
            lines.append("العمليات المسجلة: " + "، ".join(f"{a}: {n}" for a, n in actions.most_common(20)))
        acts = list(
            session.scalars(
                select(Activity)
                .where(
                    Activity.actor_user_id == uid, Activity.occurred_at >= start, Activity.occurred_at <= end
                )
                .order_by(Activity.occurred_at)
                .limit(30)
            )
        )
        names = company_names(session, {a.company_id for a in acts})
        for a in acts:
            name = names.get(a.company_id or "", "")
            lines.append(f"- نشاط {a.kind} [{fmt(a.occurred_at)}] {name}: {a.summary or ''}")
        sent = (
            session.scalar(
                select(func.count(Message.id)).where(
                    Message.direction == "outbound",
                    Message.sent_by_user_id == uid,
                    Message.occurred_at >= start,
                    Message.occurred_at <= end,
                )
            )
            or 0
        )
        inbound = (
            session.scalar(
                select(func.count(Message.id)).where(
                    Message.direction == "inbound", Message.occurred_at >= start, Message.occurred_at <= end
                )
            )
            or 0
        )
        lines.append(f"رسائل أرسلها المشغل: {sent}؛ رسائل واردة خلال الوردية: {inbound}")
        done_tasks = list(
            session.scalars(
                select(Task).where(Task.completed_at >= start, Task.completed_at <= end).limit(15)
            )
        )
        created_tasks = (
            session.scalar(
                select(func.count(Task.id)).where(
                    Task.created_by == uid, Task.created_at >= start, Task.created_at <= end
                )
            )
            or 0
        )
        lines.append(f"مهام أُنشئت: {created_tasks}؛ مهام أُنجزت: {len(done_tasks)}")
        for t in done_tasks:
            lines.append(f"- مهمة منجزة: {t.title}")
        pending = list(
            session.scalars(
                select(Task)
                .where(
                    Task.status == "open", Task.due_at.is_not(None), Task.due_at <= end + timedelta(days=1)
                )
                .order_by(Task.due_at)
                .limit(15)
            )
        )
        tnames = company_names(session, {t.company_id for t in pending})
        for t in pending:
            lines.append(
                f"- مهمة مفتوحة مستحقة {fmt(t.due_at)}: {t.title} {tnames.get(t.company_id or '', '')}"
            )
        decided = Counter(
            dict(
                session.execute(
                    select(AiSuggestion.decision, func.count(AiSuggestion.id))
                    .where(
                        AiSuggestion.decided_by == uid,
                        AiSuggestion.decided_at >= start,
                        AiSuggestion.decided_at <= end,
                    )
                    .group_by(AiSuggestion.decision)
                ).all()
            )
        )
        if decided:
            lines.append(
                "قرارات اقتراحات الذكاء الاصطناعي: " + "، ".join(f"{k}: {v}" for k, v in decided.items())
            )
        waiting = waiting_conversations(session)
        cnames = company_names(session, {c.company_id for c in waiting})
        for c in waiting:
            lines.append(
                f"- ردّ ينتظر: {cnames.get(c.company_id or '', c.wa_jid)} منذ {fmt(c.last_inbound_at)}"
                + (f" (النية: {c.ai_intent_latest})" if c.ai_intent_latest else "")
            )
        if shift.handover_note:
            lines.append(f"ملاحظة التسليم المكتوبة: {shift.handover_note}")
        data = "\n".join(lines)
        return finish_prep(
            Prepared(
                self.kind,
                fence("SHIFT DATA", data),
                None,
                refs={"shift_id": shift.id},
                inputs={"shift_id": shift.id},
                ctx={"data": data},
                evidence=Evidence(data),
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        def items(key: str) -> list[str]:
            return [clean_text(x) for x in output.get(key) or [] if clean_text(x)]

        handover = clean_text(output.get("handover_text"))
        flags = text_flags(handover, prep, max_len=800)
        result = {
            "done": items("done"),
            "pending": items("pending"),
            "risks": items("risks"),
            "handover_text": handover,
            "flags": unique(flags),
        }
        return Checked(result, result["flags"])

    def on_persist(
        self, session: Session, job: Any, output: dict[str, Any], prep: Prepared, suggestions: list[Any]
    ) -> None:
        shift = session.get(Shift, prep.refs["shift_id"])
        if shift is None:
            return
        before = shift.ai_summary_json
        shift.ai_summary_json = {**output, "job_id": job.id, "generated_at": now_utc().isoformat()}
        audit.record(
            session,
            actor_user_id=job.created_by,
            action="shift.ai_summary",
            entity_type="shift",
            entity_id=shift.id,
            before={"ai_summary_json": before} if before else None,
            after={"job_id": job.id},
        )
