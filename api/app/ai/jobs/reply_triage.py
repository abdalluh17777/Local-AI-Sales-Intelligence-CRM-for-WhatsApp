"""``reply_triage``: intent, entities, three replies and record-update suggestions for an inbound reply."""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai import policy
from app.ai.bundler import build_bundle, message_text
from app.ai.jobs.base import (
    INTERNAL_RETRY,
    REPLY_MAX,
    UNSUPPORTED_CLAIM,
    Checked,
    JobSpec,
    Prepared,
    SuggestionDraft,
    claim_retry,
    clean_text,
    fence,
    finish_prep,
    get_company,
    get_contact,
    get_conversation,
    sender_name,
    text_flags,
    unique,
    unsupported_claims,
)
from app.ai.validation import Grounding, _norm, detect_language, honorific_names
from app.core.errors import AppError
from app.core.normalize import is_valid_email, normalize_email, normalize_phone
from app.core.time import now_utc
from app.core.ws import hub
from app.models.whatsapp import Conversation, Message
from app.services.contacts import find_duplicate
from app.services.notifications import notify

SUSPECTED_OPT_OUT = "suspected_opt_out"  # app.wa.service.SUSPECTED_OPT_OUT (set by the webhook)

INTENTS = [
    "interested",
    "wants_details",
    "wants_price",
    "wants_demo",
    "not_now",
    "not_interested",
    "wrong_person",
    "redirect_to",
    "question",
    "opt_out",
    "other",
]
INTENT_AR = {
    "interested": "مهتم",
    "wants_details": "يريد تفاصيل",
    "wants_price": "يسأل عن السعر",
    "wants_demo": "يريد عرضًا توضيحيًا",
    "not_now": "ليس الآن",
    "not_interested": "غير مهتم",
    "wrong_person": "الشخص غير المناسب",
    "redirect_to": "أحالنا إلى شخص آخر",
    "question": "سؤال",
    "opt_out": "طلب التوقف",
    "other": "أخرى",
}
STAGES = {"contacted", "qualified", "opportunity", "lost"}
ENTITY_KEYS = ("names", "roles", "phones", "emails", "dates", "projects", "objections")
UNGROUNDED = "ungrounded_entity"

# Deterministic rules over the model's answer (benchmark: a bare «مرحبا» was promoted to
# «فرصة» with score 85, needs_attention was true in 22 of 27 replies, every reply started with «وعليكم السلام»
# and an opt-out got three identical closings). The model classifies; these tables decide what the operator
# sees.
#
# The stage changes an intent may suggest (anything else -> no stage suggestion).
ALLOWED_STAGES: dict[str, frozenset[str]] = {
    "interested": frozenset({"contacted", "qualified"}),
    "wants_details": frozenset({"contacted", "qualified"}),
    "wants_price": frozenset({"contacted", "qualified", "opportunity"}),
    "wants_demo": frozenset({"contacted", "qualified", "opportunity"}),
    "question": frozenset({"contacted", "qualified"}),
    "not_now": frozenset({"contacted", "qualified"}),
    "not_interested": frozenset({"contacted", "lost"}),
    "wrong_person": frozenset({"contacted"}),
    "redirect_to": frozenset({"contacted"}),
    "opt_out": frozenset({"lost"}),
    "other": frozenset({"contacted"}),
}
# Upper bound of interest_score per intent (the model says 85 for almost everything positive).
SCORE_CAP: dict[str, int] = {
    "opt_out": 5,
    "not_interested": 10,
    "not_now": 40,
    "wrong_person": 40,
    "redirect_to": 50,
    "other": 60,
    "question": 70,
    "interested": 75,
}
# How many replies an intent needs (the rest are near-duplicates: one closing is enough for an opt-out).
REPLY_LIMIT: dict[str, int] = {"opt_out": 1, "not_interested": 1, "wrong_person": 2, "redirect_to": 2}
# The model's needs_attention is honoured for these intents only; an opt-out always needs a person.
ATTENTION_INTENTS = frozenset({"other", "question", "not_interested", "wrong_person"})
DEFAULT_TASK_DAYS = 3

_GREETING_PREFIX = re.compile(r"^\s*و?عليكم\s+السلام(?:\s+ورحمة\s+الله(?:\s+وبركاته)?)?[\s،,.!؛;:-]*")
_CUSTOMER_GREETS = re.compile(r"(?<![؀-ۿ])(?:ال)?سلام\s+عليكم")


def customer_greeted(text: str | None) -> bool:
    """True when the newest customer message opens a greeting («السلام عليكم»; the reply «وعليكم السلام» to
    our own greeting does not count)."""

    return bool(_CUSTOMER_GREETS.search(text or ""))


def strip_misplaced_greeting(text: str, greeted: bool | None) -> str:
    """«وعليكم السلام…» belongs only in an answer to a greeting; the model writes it after OUR opening too."""

    if greeted is not False or not text:
        return text
    stripped = _GREETING_PREFIX.sub("", text, count=1).lstrip()
    return stripped or text


def allowed_stage(intent: str, stage: Any) -> str | None:
    return stage if stage in ALLOWED_STAGES.get(intent, frozenset()) else None


def capped_score(intent: str, score: Any) -> int:
    value = (
        max(0, min(100, int(score))) if isinstance(score, (int, float)) and not isinstance(score, bool) else 0
    )
    return min(value, SCORE_CAP.get(intent, 100))


def task_items(raw: Any, default_days: int) -> list[dict[str, Any]]:
    """Suggested tasks as ``{title, due_in_days}``: plain strings (schema v4) or the older objects."""

    out: list[dict[str, Any]] = []
    for t in (raw or [])[:3]:
        if isinstance(t, str):
            title, due = clean_text(t), default_days
        elif isinstance(t, dict):
            title = clean_text(t.get("title"))
            due = t.get("due_in_days")
            due = int(due) if isinstance(due, (int, float)) and not isinstance(due, bool) else default_days
        else:
            continue
        if title:
            out.append({"title": title[:200], "due_in_days": max(0, min(365, due))})
    return out


HONORIFICS = (
    "المهندسة ",
    "المهندس ",
    "الأستاذة ",
    "الأستاذ ",
    "الدكتور ",
    "م. ",
    "م.",
    "د. ",
    "د.",
    "أ. ",
    "أ.",
    "م ",
)


def strip_honorific(name: str) -> str:
    """«م. خالد» -> «خالد» (the title belongs in the role or the salutation, not in the name)."""

    for h in HONORIFICS:
        if name.startswith(h) and len(name) > len(h) + 1:
            return name[len(h) :].strip()
    return name


def clean_contact(raw: Any) -> dict[str, Any] | None:
    """Normalise a suggested contact; ``None`` when it has no phone and no e-mail."""

    if not isinstance(raw, dict):
        return None
    name = strip_honorific(clean_text(raw.get("name")))
    role = clean_text(raw.get("role")) or None
    phone_raw = clean_text(raw.get("phone"))
    email_raw = clean_text(raw.get("email"))
    phones = [phone_raw] if phone_raw else []
    emails = [normalize_email(email_raw)] if email_raw and is_valid_email(normalize_email(email_raw)) else []
    if not phones and not emails:
        return None
    e164 = [p for p in (normalize_phone(x) for x in phones) if p]
    return {
        "name": name,
        "role": role,
        "phone": e164[0] if e164 else (phones[0] if phones else None),
        "email": emails[0] if emails else None,
        "phones": phones,
        "phones_e164": e164,
        "emails": emails,
    }


def existing_channels(session: Session, contact: dict[str, Any]) -> list[dict[str, Any]]:
    """Channels of a suggested contact that already belong to someone (shown as «مسجل مسبقًا»)."""

    from app.models.contacts import Contact

    found = []
    for value in [*contact.get("phones_e164", []), *contact.get("emails", [])]:
        dup = find_duplicate(session, value)
        if dup is not None:
            owner = session.get(Contact, dup.contact_id)
            found.append(
                {
                    "value": value,
                    "contact_id": dup.contact_id,
                    "contact_name": owner.full_name if owner else None,
                }
            )
    return found


def known_names(contact: Any, company: Any) -> list[str]:
    return [n for n in (getattr(contact, "full_name", None), getattr(company, "name", None)) if n]


def ground_entities(
    entities: dict[str, list[str]], grounding: Grounding, dropped: dict[str, list[str]]
) -> dict[str, list[str]]:
    """Names, phones and e-mails the thread does not contain are dropped)."""

    checks = {
        "names": lambda v: grounding.name(strip_honorific(v)),
        "phones": grounding.phone,
        "emails": grounding.email,
    }
    out = dict(entities)
    for key, ok in checks.items():
        kept = [v for v in entities.get(key, []) if ok(v)]
        gone = [v for v in entities.get(key, []) if v not in kept]
        if gone:
            dropped.setdefault(key, []).extend(gone)
        out[key] = kept
    return out


def ground_contact(raw: Any, grounding: Grounding, dropped: dict[str, list[str]]) -> Any:
    """The suggested contact without a name / phone / e-mail the thread does not contain."""

    if not isinstance(raw, dict):
        return raw
    out = dict(raw)
    name = clean_text(raw.get("name"))
    if name and not grounding.name(strip_honorific(name)):
        dropped.setdefault("new_contact.name", []).append(name)
        out["name"] = ""
    phone = clean_text(raw.get("phone"))
    if phone and not grounding.phone(phone):
        dropped.setdefault("new_contact.phone", []).append(phone)
        out["phone"] = ""
    email = clean_text(raw.get("email"))
    if email and not grounding.email(email):
        dropped.setdefault("new_contact.email", []).append(email)
        out["email"] = ""
    return out


def summary_names(summary: str, grounding: Grounding, dropped: dict[str, list[str]]) -> list[str]:
    """Names the summary introduces: an ungrounded entity it repeats, or a titled name («م. أحمد») that the
    thread does not contain."""

    found: list[str] = []
    norm = _norm(summary or "")
    for key in ("names", "new_contact.name"):
        for name in dropped.get(key, []):
            core = _norm(strip_honorific(name)).strip()
            if core and core in norm and name not in found:
                found.append(name)
    for name in honorific_names(summary or ""):
        if not grounding.name(name) and name not in found:
            found.append(name)
    return found


class ReplyTriage(JobSpec):
    kind = "reply_triage"
    creative = False

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        conv = get_conversation(session, inputs.get("conversation_id"))
        company = get_company(session, conv.company_id, required=False)
        contact = get_contact(session, conv.contact_id)
        bundle = build_bundle(session, self.kind, company=company, contact=contact, conversation=conv)
        has_inbound = (
            session.query(Message.id)
            .filter(Message.conversation_id == conv.id, Message.direction == "inbound")
            .first()
        )
        if not has_inbound or not bundle.messages_text.strip():
            raise AppError("no_inbound", "لا توجد رسالة واردة لتحليلها في هذه المحادثة", 409)
        # a reply in a conversation we never wrote to is a first message: a link there is a hard flag
        has_outbound = (
            session.query(Message.id)
            .filter(
                Message.conversation_id == conv.id,
                Message.direction.in_(("outbound", "out")),
                Message.status != "failed",
            )
            .first()
        )
        # The newest customer message decides the language and the greeting rule (not the whole thread,
        # where our own Arabic opening and «السلام عليكم» would win).
        newest = session.scalars(
            select(Message)
            .where(Message.conversation_id == conv.id, Message.direction == "inbound")
            .order_by(Message.occurred_at.desc(), Message.id.desc())
            .limit(1)
        ).first()
        newest_text = message_text(newest) if newest is not None else ""
        language = detect_language(newest_text) if newest_text.strip() else bundle.language
        sender = sender_name(session, actor_user_id)
        if sender.startswith("{{"):
            sender = "فريق معمار"
        lines = [
            f"LANGUAGE OF THE CUSTOMER: {'English' if language == 'en' else 'Arabic'}",
            f"SENDER (you, writing the replies): {sender} من منصة «معمار»"
            " — never part of the customer's company",
            f"CUSTOMER: {contact.full_name if contact else 'غير معروف'}"
            + (f" — {company.name}" if company else ""),
            f"NEWEST CUSTOMER MESSAGE: {newest_text[:500] or '[مرفق بلا نص]'}",
            fence("THREAD", bundle.messages_text),
        ]
        prep = finish_prep(
            Prepared(
                self.kind,
                "\n".join(lines),
                bundle,
                refs={
                    "conversation_id": conv.id,
                    "company_id": conv.company_id,
                    "contact_id": conv.contact_id,
                    "message_id": inputs.get("message_id"),
                },
                inputs={"conversation_id": conv.id, "message_id": inputs.get("message_id")},
                ctx={
                    "notify": bool(inputs.get("notify")),
                    "assigned_user_id": conv.assigned_user_id,
                    "title": company.name if company else (contact.full_name if contact else conv.wa_jid),
                    # names the model was given besides the thread (the CUSTOMER line)
                    "known_names": known_names(contact, company),
                    "first_message": not has_outbound,
                    "customer_greeted": customer_greeted(newest_text),
                },
            )
        )
        prep.language = language
        return prep

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        intent = output.get("intent") if output.get("intent") in INTENTS else "other"
        replies = []
        flags: list[str] = []
        claim_sentences: list[str] = []
        greeted = prep.ctx.get("customer_greeted")
        for r in (output.get("suggested_replies") or [])[:3]:
            text = strip_misplaced_greeting(clean_text(r.get("text")), greeted)
            rf = text_flags(text, prep, max_len=REPLY_MAX, first_message=bool(prep.ctx.get("first_message")))
            claims = unsupported_claims(session, text, prep)
            if claims:
                rf.append(UNSUPPORTED_CLAIM)
                claim_sentences += claims
            reply = {"label": clean_text(r.get("label")) or "رد", "text": text, "flags": unique(rf)}
            if claims:
                reply["claims"] = claims
            replies.append(policy.mark(reply))
            flags += rf
        # as many offerable replies as the intent needs (one closing for an opt-out); policy-rejected ones
        # stay in the output for the audit
        limit = REPLY_LIMIT.get(intent, 3)
        offered = 0
        kept = []
        for reply in replies:
            if reply["offerable"]:
                if offered >= limit:
                    continue
                offered += 1
            kept.append(reply)
        replies = kept
        thread = prep.bundle.messages_text if prep.bundle else ""
        grounding = Grounding(thread, *prep.ctx.get("known_names", []))
        dropped: dict[str, list[str]] = {}
        upd = output.get("suggested_updates") or {}
        stage = allowed_stage(intent, upd.get("lifecycle_stage"))
        days = upd.get("next_followup_days")
        days = (
            int(days)
            if isinstance(days, (int, float)) and not isinstance(days, bool) and 0 < days <= 365
            else None
        )
        tasks = task_items(upd.get("tasks"), days or DEFAULT_TASK_DAYS)
        new_contact = clean_contact(ground_contact(upd.get("new_contact"), grounding, dropped))
        if new_contact is not None:
            new_contact["existing"] = existing_channels(session, new_contact)
        opt_out = bool(upd.get("opt_out")) or intent == "opt_out"
        entities = {
            k: [clean_text(v) for v in ((output.get("entities") or {}).get(k) or []) if clean_text(v)][:10]
            for k in ENTITY_KEYS
        }
        entities = ground_entities(entities, grounding, dropped)
        summary = clean_text(output.get("summary"))
        new_names = summary_names(summary, grounding, dropped)
        if new_names:
            dropped.setdefault("summary_names", []).extend(new_names)
        if dropped:
            flags.append(UNGROUNDED)
        needs_attention = opt_out or (bool(output.get("needs_attention")) and intent in ATTENTION_INTENTS)
        if "internal_leak" in flags and can_retry:
            return Checked(output, ["internal_leak"], retry=INTERNAL_RETRY)
        if claim_sentences and can_retry:
            return Checked(output, [UNSUPPORTED_CLAIM], retry=claim_retry(claim_sentences))
        if opt_out:
            flags.append("opt_out")
        score = capped_score(intent, output.get("interest_score"))
        result = {
            "intent": intent,
            "intent_ar": INTENT_AR[intent],
            "interest_score": score,
            "entities": entities,
            "summary": summary,
            "suggested_replies": replies,
            "suggested_updates": {
                "lifecycle_stage": stage,
                "deal_stage_hint": clean_text(upd.get("deal_stage_hint")) or None,
                "next_followup_days": days,
                "tasks": tasks,
                "new_contact": new_contact,
                "opt_out": opt_out,
            },
            "needs_attention": needs_attention,
            "language": prep.language,
            "flags": unique(flags),
        }
        if dropped:
            result["ungrounded"] = dropped  # what the model named that the thread does not contain
        held = policy.rejected(replies, "label")
        if held:
            result["rejected_by_policy"] = held  # kept for the audit, never offered
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        refs = {k: prep.refs.get(k) for k in ("conversation_id", "company_id", "contact_id")}
        score = output.get("interest_score")
        out = [
            SuggestionDraft(
                "reply",
                {"source": "reply_triage", "intent": output["intent"], "interest_score": score, **r},
                **refs,
            )
            for r in output["suggested_replies"]
            # the shared offer policy: a hard flag (forbidden phrase, internal line, unsupported claim,
            # a link in a first message) is never offered; soft flags are offered but must be edited first
            if policy.offerable(r.get("flags"))
        ]
        upd = output["suggested_updates"]
        if any(
            upd.get(k)
            for k in (
                "lifecycle_stage",
                "deal_stage_hint",
                "next_followup_days",
                "tasks",
                "new_contact",
                "opt_out",
            )
        ):
            out.append(
                SuggestionDraft(
                    "update",
                    {
                        **upd,
                        "intent": output["intent"],
                        "summary": output["summary"],
                        "interest_score": score,
                    },
                    **refs,
                )
            )
        if upd.get("new_contact"):
            out.append(
                SuggestionDraft(
                    "contact",
                    {
                        "source": "reply_triage",
                        "new_contact": upd["new_contact"],
                        "confidence": 0.8,
                        "existing": upd["new_contact"].get("existing", []),
                        "interest_score": score,
                    },
                    **refs,
                )
            )
        return out

    def on_persist(
        self, session: Session, job: Any, output: dict[str, Any], prep: Prepared, suggestions: list[Any]
    ) -> None:
        conv = session.get(Conversation, prep.refs["conversation_id"])
        if conv is None:
            return
        if conv.ai_intent_latest != SUSPECTED_OPT_OUT:  # the operator's pending decision stays visible
            conv.ai_intent_latest = output["intent"]
        conv.updated_at = now_utc()
        payload = {
            "conversation_id": conv.id,
            "company_id": conv.company_id,
            "contact_id": conv.contact_id,
            "job_id": job.id,
            "intent": output["intent"],
            "needs_attention": output["needs_attention"],
            "suggestion_ids": [s.id for s in suggestions],
        }
        hub.publish_after_commit(session, "ai.suggestion", payload)
        if prep.ctx.get("notify"):
            body = f"{prep.ctx.get('title') or ''}: {INTENT_AR[output['intent']]}"
            if output.get("summary"):
                body += f" — {output['summary']}"
            notify(
                session,
                prep.ctx.get("assigned_user_id"),
                "ai.suggestions",
                "اقتراحات جاهزة",
                body[:500],
                f"/inbox/{conv.id}",
            )
