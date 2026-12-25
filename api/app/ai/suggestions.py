"""AI suggestions: list, accept (optionally applying record updates) and reject.

Accepting never sends anything: a ``reply`` suggestion records the decision and the final text; the inbox
sends through the WhatsApp package's endpoint. ``update``/``contact`` suggestions apply, on request, a
lifecycle stage, a follow-up task (assigned to the actor), suggested tasks, a new contact with its channels
(an existing channel attaches to its contact instead) and an opt-out (blocklist + consent).
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai import policy
from app.ai.dto import AcceptIn, ApplyIn, SuggestionOut
from app.core.deps import Ctx
from app.core.errors import AppError, conflict
from app.core.ids import new_id
from app.core.normalize import normalize_phone
from app.core.time import now_utc
from app.core.ws import hub
from app.models.ai import AiSuggestion
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.timeline import Activity, Task
from app.models.whatsapp import Blocklist, Conversation, Message
from app.schemas.crm import ChannelIn, CompanyPatchIn, ContactCreateIn
from app.services import audit
from app.services import companies as companies_service
from app.services import contacts as contacts_service

TEXT_KINDS = {"reply", "opening", "proofread", "variant", "summary", "email"}
MAX_DAYS = 365


def to_out(s: AiSuggestion) -> SuggestionOut:
    return SuggestionOut(
        id=s.id,
        job_id=s.job_id,
        kind=s.kind,
        conversation_id=s.conversation_id,
        company_id=s.company_id,
        contact_id=s.contact_id,
        payload=s.payload_json or {},
        decision=s.decision,
        decided_by=s.decided_by,
        decided_at=s.decided_at,
        final_text=s.final_text,
        created_at=s.created_at,
    )


def list_suggestions(
    session: Session,
    *,
    conversation_id: str | None = None,
    company_id: str | None = None,
    contact_id: str | None = None,
    status: list[str] | None = None,
    kind: list[str] | None = None,
    job_id: str | None = None,
    limit: int = 50,
) -> tuple[list[AiSuggestion], int]:
    stmt = select(AiSuggestion)
    if conversation_id:
        stmt = stmt.where(AiSuggestion.conversation_id == conversation_id)
    if company_id:
        stmt = stmt.where(AiSuggestion.company_id == company_id)
    if contact_id:
        stmt = stmt.where(AiSuggestion.contact_id == contact_id)
    if status:
        stmt = stmt.where(AiSuggestion.decision.in_(status))
    if kind:
        stmt = stmt.where(AiSuggestion.kind.in_(kind))
    if job_id:
        stmt = stmt.where(AiSuggestion.job_id == job_id)
    total = int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = list(session.scalars(stmt.order_by(AiSuggestion.created_at.desc(), AiSuggestion.id).limit(limit)))
    return rows, total


def _get_pending(session: Session, suggestion_id: str) -> AiSuggestion:
    s = session.get(AiSuggestion, suggestion_id)
    if s is None:
        raise AppError("not_found", "الاقتراح غير موجود", 404, {"id": suggestion_id})
    if s.decision != "pending":
        raise conflict("already_decided", "تم البت في هذا الاقتراح مسبقًا", {"decision": s.decision})
    return s


def _suggested_text(s: AiSuggestion) -> str | None:
    p = s.payload_json or {}
    for key in ("text", "corrected_text", "body", "sentence", "answer", "summary"):
        if isinstance(p.get(key), str):
            return p[key]
    return None


def _decided(s: AiSuggestion, ctx: Ctx, decision: str, final_text: str | None) -> None:
    s.decision = decision
    s.final_text = final_text
    s.decided_by = ctx.user_id
    s.decided_at = now_utc()
    s.updated_by = ctx.user_id


def _publish(session: Session, s: AiSuggestion, applied: dict[str, Any]) -> None:
    hub.publish_after_commit(
        session,
        "ai.suggestion.decided",
        {
            "id": s.id,
            "kind": s.kind,
            "decision": s.decision,
            "conversation_id": s.conversation_id,
            "company_id": s.company_id,
            "contact_id": s.contact_id,
            "applied": sorted(applied),
        },
    )


# --------------------------------------------------------------------------------------------------------
# Applying record updates
# --------------------------------------------------------------------------------------------------------
def _choose(apply: ApplyIn | None, key: str, suggested: Any) -> Any:
    """Value to apply: everything suggested when ``apply`` is omitted; else only the keys given."""

    if apply is None:
        return suggested
    value = getattr(apply, key)
    if value is None or value is False:
        return None
    if value is True:
        return suggested
    return value


def _apply_stage(
    session: Session, ctx: Ctx, s: AiSuggestion, stage: Any, out: dict[str, Any], msgs: list[str]
) -> None:
    stage = getattr(stage, "value", stage)
    if not stage or not s.company_id:
        return
    company = session.get(Company, s.company_id)
    if company is None:
        return
    before = company.lifecycle_stage
    if before == stage:
        msgs.append("مرحلة العميل كما هي")
        return
    companies_service.update_company(session, ctx, company.id, CompanyPatchIn(lifecycle_stage=stage))
    out["lifecycle_stage"] = {"from": before, "to": stage}
    msgs.append(f"تغيّرت مرحلة العميل من {before} إلى {stage}")


def _new_task(
    session: Session, ctx: Ctx, s: AiSuggestion, title: str, days: int, kind: str, description: str | None
) -> Task:
    due = now_utc() + timedelta(days=max(0, min(MAX_DAYS, int(days))))  # a stored payload is clamped too
    task = Task(
        id=new_id(),
        title=title[:300],
        description=description,
        due_at=due,
        reminder_at=due,
        priority="medium",
        status="open",
        kind=kind,
        company_id=s.company_id,
        contact_id=s.contact_id,
        assignee_user_id=ctx.user_id,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(task)
    session.flush()
    audit.record_ctx(
        session,
        ctx,
        "task.create",
        "task",
        task.id,
        None,
        {
            "title": task.title,
            "due_at": task.due_at,
            "kind": kind,
            "source": "ai_suggestion",
            "suggestion_id": s.id,
        },
    )
    hub.publish_after_commit(session, "task.created", {"id": task.id, "company_id": task.company_id})
    return task


def _company_label(session: Session, s: AiSuggestion) -> str:
    if s.company_id:
        company = session.get(Company, s.company_id)
        if company:
            return company.name
    if s.contact_id:
        contact = session.get(Contact, s.contact_id)
        if contact:
            return contact.full_name
    return ""


def _apply_contact(
    session: Session, ctx: Ctx, s: AiSuggestion, data: dict[str, Any], out: dict[str, Any], msgs: list[str]
) -> None:
    """Create the suggested contact; a channel that already exists attaches to its contact instead."""

    name = str(data.get("name") or "").strip()
    role = str(data.get("role") or "").strip() or None
    raw_values = [*(data.get("phones") or []), *(data.get("emails") or [])]
    if data.get("phone"):
        raw_values.append(data["phone"])
    if data.get("email"):
        raw_values.append(data["email"])
    existing_contact: Contact | None = None
    fresh: list[str] = []
    invalid: list[str] = []
    for raw in dict.fromkeys(str(v).strip() for v in raw_values if str(v).strip()):
        try:
            parsed = contacts_service.parse_channel(raw)
        except AppError:
            invalid.append(raw)
            continue
        dup = None
        for p in parsed:
            dup = contacts_service.find_duplicate(session, p.value_normalized)
            if dup is not None:
                break
        if dup is not None:
            existing_contact = existing_contact or session.get(Contact, dup.contact_id)
        else:
            fresh.append(raw)
    company_id = s.company_id
    if existing_contact is not None:
        added = []
        for raw in fresh:
            try:
                contacts_service.add_channels(
                    session,
                    ctx,
                    contacts_service.load(session, existing_contact.id),
                    ChannelIn(value_raw=raw, source="ai_suggestion"),
                )
                added.append(raw)
            except AppError:
                invalid.append(raw)
        if company_id and not existing_contact.company_id:
            existing_contact.company_id = company_id
        out["contact"] = {
            "status": "existing",
            "contact_id": existing_contact.id,
            "name": existing_contact.full_name,
            "added_channels": added,
        }
        msgs.append(
            f"الرقم أو البريد مسجل مسبقًا لجهة الاتصال «{existing_contact.full_name}»؛ رُبط بها الاقتراح"
        )
        s.contact_id = s.contact_id or existing_contact.id
        return
    if not fresh:
        msgs.append("لا يوجد رقم أو بريد صالح لإضافة جهة الاتصال")
        out["contact"] = {"status": "skipped", "invalid": invalid}
        return
    contact = contacts_service.create_contact(
        session,
        ctx,
        ContactCreateIn(
            company_id=company_id,
            full_name=name or "جهة اتصال مقترحة",
            role=role,
            source="voice_memo" if s.kind == "call_note" else "ai_suggestion",
            channels=[ChannelIn(value_raw=v, source="ai_suggestion", confidence=0.8) for v in fresh],
        ),
    )
    out["contact"] = {
        "status": "created",
        "contact_id": contact.id,
        "name": contact.full_name,
        "invalid": invalid,
    }
    msgs.append(f"أُضيفت جهة الاتصال «{contact.full_name}»")


def _jid_phone(jid: str | None) -> str | None:
    if not jid or "@" not in jid:
        return None
    return normalize_phone("+" + jid.split("@", 1)[0].split(":", 1)[0])


def _apply_opt_out(session: Session, ctx: Ctx, s: AiSuggestion, out: dict[str, Any], msgs: list[str]) -> None:
    reason = "طلب إيقاف التواصل (اقتراح المساعد بعد مراجعة المشغل)"
    conv = session.get(Conversation, s.conversation_id) if s.conversation_id else None
    if conv is not None:
        last_in = session.scalars(
            select(Message)
            .where(Message.conversation_id == conv.id, Message.direction.in_(("inbound", "in")))
            .order_by(Message.occurred_at.desc())
            .limit(1)
        ).first()
        if last_in is not None and last_in.body:
            reason = f"{reason}: {last_in.body.strip()}"[:2000]
    contact_id = s.contact_id or (conv.contact_id if conv else None)
    if contact_id:
        contacts_service.opt_out(session, ctx, contact_id, reason)
    if conv is not None:
        phone = _jid_phone(conv.wa_jid)
        row = contacts_service.blocklist_add(session, ctx, phone, conv.wa_jid, reason, "manual")
        if row is None and phone and conv.wa_jid:
            # the number is already blocked (through the contact's channel): record the WhatsApp id on it too
            existing = session.scalars(select(Blocklist).where(Blocklist.value_e164 == phone)).first()
            if existing is not None and not existing.wa_jid:
                existing.wa_jid = conv.wa_jid
        conv.state = "opted_out"
        conv.awaiting_until = None
        conv.ai_intent_latest = "opt_out"  # clears a suspected opt-out (needs_attention)
        conv.updated_by = ctx.user_id
        # same effects as the webhook path: waiting/held sends cancelled, enrollments stopped
        contacts_service.stop_pending_sends(session, e164=phone, jid=conv.wa_jid)
    if not contact_id and conv is None:
        msgs.append("لا توجد جهة اتصال أو محادثة لتطبيق إلغاء الاشتراك")
        return
    out["opt_out"] = {"contact_id": contact_id, "conversation_id": conv.id if conv else None}
    msgs.append("أُضيف الرقم إلى قائمة المنع وسُجّل إلغاء الاشتراك")


def _apply_call_note(
    session: Session,
    ctx: Ctx,
    s: AiSuggestion,
    payload: dict[str, Any],
    apply: ApplyIn | None,
    final_text: str | None,
    out: dict[str, Any],
    msgs: list[str],
) -> None:
    """A voice memo: the call activity (company stage lead -> contacted), a task for the next
    action and the contacts named with a phone or e-mail."""

    from app.services import activities

    inter = payload.get("interaction") or {}
    summary = (final_text or payload.get("summary") or "").strip() or "مذكرة مكالمة"
    if apply is None or apply.activity is not False:
        company = session.get(Company, s.company_id) if s.company_id else None
        row = activities.log(
            session,
            kind="call",
            actor_user_id=ctx.user_id,
            company_id=s.company_id,
            contact_id=s.contact_id,
            deal_id=payload.get("deal_id"),
            summary=summary[:2000],
            payload={
                "source": "voice_memo",
                "outcome": inter.get("outcome"),
                "next_action": inter.get("next_action"),
                "transcript": (payload.get("transcript") or "")[:8000],
                "attachment_id": payload.get("attachment_id"),
                "suggestion_id": s.id,
            },
            ref_table="ai_suggestions",
            ref_id=s.id,
        )
        if company is not None:
            activities.touch_company_contact(session, ctx, company, "call", row.occurred_at)
        audit.record_ctx(
            session,
            ctx,
            "activity.create",
            "activity",
            row.id,
            None,
            {"kind": "call", "source": "voice_memo"},
        )
        out["activity"] = {"id": row.id, "kind": "call"}
        msgs.append("سُجّلت المكالمة في السجل الزمني")
    next_action = str(inter.get("next_action") or "").strip()
    if next_action and (apply is None or apply.tasks is not False):
        days = apply.next_followup_days if apply is not None else None
        days = days if isinstance(days, int) and not isinstance(days, bool) else 1
        task = _new_task(session, ctx, s, next_action, days, "followup", summary[:2000])
        out["task"] = {"id": task.id, "due_at": task.due_at.isoformat()}
        msgs.append(f"أُنشئت مهمة: {next_action[:80]}")
    if apply is None or apply.new_contact is not False:
        created = []
        for c in inter.get("contacts") or []:
            if not isinstance(c, dict):
                continue
            if not (c.get("phones") or c.get("emails") or c.get("phone") or c.get("email")):
                continue
            one: dict[str, Any] = {}
            _apply_contact(session, ctx, s, c, one, msgs)
            if one.get("contact"):
                created.append(one["contact"])
        if created:
            out["contacts"] = created


def check_offer(s: AiSuggestion, final_text: str | None) -> None:
    """The shared offer policy on accept: a text with a hard flag is never used (409 ``not_offerable``;
    such rows are no longer created, older ones may exist); a text with a soft flag is used only once edited
    (409 ``edit_required`` when ``final_text`` is missing or unchanged)."""

    if s.kind not in policy.GATED_KINDS:
        return
    flags = (s.payload_json or {}).get("flags") or []
    hard = policy.hard_flags(flags)
    if hard:
        raise conflict("not_offerable", "لا يُستخدم هذا النص لأنه خالف قواعد الكتابة", {"flags": hard})
    soft = policy.soft_flags(flags)
    suggested = (_suggested_text(s) or "").strip()
    if soft and (final_text is None or final_text.strip() == suggested):
        raise conflict(
            "edit_required", "عدّل النص قبل استخدامه: عليه ملاحظات من المدقق الآلي", {"flags": soft}
        )


def accept(
    session: Session, ctx: Ctx, suggestion_id: str, body: AcceptIn
) -> tuple[AiSuggestion, dict[str, Any], list[str]]:
    s = _get_pending(session, suggestion_id)
    payload = dict(s.payload_json or {})
    applied: dict[str, Any] = {}
    msgs: list[str] = []
    apply = body.apply
    suggested_text = _suggested_text(s)
    final_text = body.final_text if body.final_text is not None else suggested_text
    decision = (
        "edited" if body.final_text is not None and body.final_text != (suggested_text or "") else "accepted"
    )
    check_offer(s, body.final_text)

    if s.kind == "update":
        _apply_stage(
            session, ctx, s, _choose(apply, "lifecycle_stage", payload.get("lifecycle_stage")), applied, msgs
        )
        days = _choose(apply, "next_followup_days", payload.get("next_followup_days"))
        if isinstance(days, int) and not isinstance(days, bool):
            label = _company_label(session, s)
            task = _new_task(
                session,
                ctx,
                s,
                f"متابعة: {label}".strip(" :"),
                days,
                "followup",
                payload.get("summary") or payload.get("deal_stage_hint"),
            )
            applied["followup_task"] = {"id": task.id, "due_at": task.due_at.isoformat()}
            msgs.append(f"أُنشئت مهمة متابعة بعد {days} يوم")
        if _choose(apply, "tasks", bool(payload.get("tasks"))):
            ids = []
            for t in payload.get("tasks") or []:
                task = _new_task(
                    session,
                    ctx,
                    s,
                    str(t.get("title") or "مهمة"),
                    int(t.get("due_in_days") or 1),
                    "other",
                    None,
                )
                ids.append(task.id)
            if ids:
                applied["tasks"] = ids
                msgs.append(f"أُنشئت {len(ids)} مهمة")
        if payload.get("new_contact") and _choose(apply, "new_contact", True):
            _apply_contact(session, ctx, s, payload["new_contact"], applied, msgs)
            if applied.get("contact") and s.job_id:
                # the sibling «contact» card of the same triage is now done too
                for sib in session.scalars(
                    select(AiSuggestion).where(
                        AiSuggestion.job_id == s.job_id,
                        AiSuggestion.kind == "contact",
                        AiSuggestion.decision == "pending",
                    )
                ):
                    _decided(sib, ctx, "accepted", "طُبّق مع اعتماد التحديثات")
        if payload.get("opt_out") and _choose(apply, "opt_out", True):
            _apply_opt_out(session, ctx, s, applied, msgs)
        final_text = body.final_text
    elif s.kind == "contact":
        if apply is None or apply.new_contact is not False:
            _apply_contact(session, ctx, s, payload.get("new_contact") or {}, applied, msgs)
        final_text = body.final_text
    elif s.kind == "call_note":
        _apply_call_note(session, ctx, s, payload, apply, body.final_text, applied, msgs)
    elif s.kind not in TEXT_KINDS:
        raise AppError("unsupported_kind", "نوع اقتراح غير مدعوم", 422, {"kind": s.kind})

    _decided(s, ctx, decision, final_text)
    session.flush()
    if applied:
        session.add(
            Activity(
                kind="ai_suggestion_applied",
                company_id=s.company_id,
                contact_id=s.contact_id,
                ref_table="ai_suggestions",
                ref_id=s.id,
                summary="اعتماد اقتراح المساعد: " + "، ".join(msgs)[:500],
                payload_json=audit.jsonable(applied),
                occurred_at=now_utc(),
                actor_user_id=ctx.user_id,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
        )
    audit.record_ctx(
        session,
        ctx,
        f"ai_suggestion.{decision}",
        "ai_suggestion",
        s.id,
        {"decision": "pending"},
        {
            "decision": decision,
            "kind": s.kind,
            "applied": audit.jsonable(applied),
            "final_text": final_text[:500] if final_text else None,
        },
    )
    _publish(session, s, applied)
    return s, applied, msgs


def reject(session: Session, ctx: Ctx, suggestion_id: str, reason: str | None) -> AiSuggestion:
    s = _get_pending(session, suggestion_id)
    payload = dict(s.payload_json or {})
    if reason:
        payload["reject_reason"] = reason
        s.payload_json = payload
    _decided(s, ctx, "rejected", None)
    session.flush()
    audit.record_ctx(
        session,
        ctx,
        "ai_suggestion.rejected",
        "ai_suggestion",
        s.id,
        {"decision": "pending"},
        {"decision": "rejected", "kind": s.kind, "reason": reason},
    )
    _publish(session, s, {})
    return s
