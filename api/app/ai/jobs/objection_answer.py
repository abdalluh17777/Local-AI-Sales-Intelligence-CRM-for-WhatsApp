"""``objection_answer``: an honest answer from product memory with cited facts (inbox panel, ask box)."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.ai import policy
from app.ai.bundler import build_bundle
from app.ai.jobs.base import (
    INTERNAL_LEAK,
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
    text_flags,
    unique,
    unsupported_claims,
)
from app.models.whatsapp import Message

NOT_PUBLISHED = "غير منشور"


class ObjectionAnswer(JobSpec):
    kind = "objection_answer"
    creative = False

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        question = str(inputs.get("question") or "").strip()
        conv = get_conversation(session, inputs["conversation_id"]) if inputs.get("conversation_id") else None
        company_id = inputs.get("company_id") or (conv.company_id if conv else None)
        company = get_company(session, company_id, required=False)
        contact = get_contact(session, conv.contact_id) if conv else None
        bundle = build_bundle(
            session, self.kind, company=company, contact=contact, conversation=conv, question=question
        )
        # an answer sent in a conversation we never wrote to is a first message (a link there is a hard flag)
        first_message = conv is not None and not (
            session.query(Message.id)
            .filter(
                Message.conversation_id == conv.id,
                Message.direction.in_(("outbound", "out")),
                Message.status != "failed",
            )
            .first()
        )
        return finish_prep(
            Prepared(
                self.kind,
                fence("QUESTION", question),
                bundle,
                refs={
                    "conversation_id": conv.id if conv else None,
                    "company_id": company.id if company else None,
                    "contact_id": contact.id if contact else None,
                },
                inputs={
                    "question": question[:2000],
                    "conversation_id": conv.id if conv else None,
                    "company_id": company.id if company else None,
                },
                ctx={"question": question, "first_message": first_message},
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        answer = clean_text(output.get("answer"))
        facts = [clean_text(f) for f in output.get("cited_facts") or [] if clean_text(f)]
        supported = [bool(prep.evidence and prep.evidence.supports(f)) for f in facts]
        needs_team = bool(output.get("needs_team")) or NOT_PUBLISHED in answer
        flags = text_flags(answer, prep, max_len=REPLY_MAX, first_message=bool(prep.ctx.get("first_message")))
        if INTERNAL_LEAK in flags and can_retry:
            return Checked(output, [INTERNAL_LEAK], retry=INTERNAL_RETRY)
        claims = unsupported_claims(session, answer, prep)
        if claims and can_retry:
            return Checked(output, [UNSUPPORTED_CLAIM], retry=claim_retry(claims))
        if claims:
            flags.append(UNSUPPORTED_CLAIM)
        if not needs_team and not any(supported):
            if can_retry:
                return Checked(
                    output,
                    ["uncited"],
                    retry="cited_facts must be short quotes copied exactly from MEMORY that support the "
                    "answer. If MEMORY has no answer, say so and set needs_team to true. "
                    "Return the whole JSON again.",
                )
            flags.append("uncited")
        result = {
            "answer": answer,
            "cited_facts": [{"text": f, "supported": s} for f, s in zip(facts, supported, strict=True)],
            "needs_team": needs_team,
            "flags": unique(flags),
        }
        if claims:
            result["claims"] = claims
        policy.mark(result)
        if not result["offerable"]:
            # kept for the audit, never offered
            result["rejected_by_policy"] = [{"index": 0, "flags": policy.hard_flags(result["flags"])}]
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        if not policy.offerable(output.get("flags")):
            return []  # the shared offer policy: hard flags are never offered
        return [
            SuggestionDraft(
                "reply",
                {
                    "source": "objection_answer",
                    "question": prep.ctx["question"],
                    "text": output["answer"],
                    **output,
                },
                **{k: prep.refs.get(k) for k in ("conversation_id", "company_id", "contact_id")},
            )
        ]
