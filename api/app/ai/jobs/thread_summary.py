"""``thread_summary``: a hand-over summary of a conversation (stored in ``conversations.ai_summary``)."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.ai.bundler import build_bundle
from app.ai.jobs.base import (
    Checked,
    JobSpec,
    Prepared,
    SuggestionDraft,
    clean_text,
    fence,
    finish_prep,
    get_company,
    get_contact,
    get_conversation,
    text_flags,
    unique,
)
from app.core.errors import AppError
from app.core.time import now_utc
from app.core.ws import hub
from app.models.whatsapp import Conversation


class ThreadSummary(JobSpec):
    kind = "thread_summary"
    creative = False

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        conv = get_conversation(session, inputs.get("conversation_id"))
        company = get_company(session, conv.company_id, required=False)
        contact = get_contact(session, conv.contact_id)
        bundle = build_bundle(session, self.kind, company=company, contact=contact, conversation=conv)
        if not bundle.messages_text.strip():
            raise AppError("empty_thread", "لا توجد رسائل لتلخيصها في هذه المحادثة", 409)
        return finish_prep(
            Prepared(
                self.kind,
                fence("THREAD", bundle.messages_text),
                bundle,
                refs={
                    "conversation_id": conv.id,
                    "company_id": conv.company_id,
                    "contact_id": conv.contact_id,
                },
                inputs={"conversation_id": conv.id},
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        summary = clean_text(output.get("summary"))
        flags = text_flags(summary, prep, max_len=600)
        result = {
            "summary": summary,
            "open_questions": [clean_text(q) for q in output.get("open_questions") or [] if clean_text(q)],
            "next_step": clean_text(output.get("next_step")),
            "flags": unique(flags),
        }
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        return [
            SuggestionDraft(
                "summary",
                {"type": "thread_summary", "text": output["summary"], **output},
                **{k: prep.refs.get(k) for k in ("conversation_id", "company_id", "contact_id")},
            )
        ]

    def on_persist(
        self, session: Session, job: Any, output: dict[str, Any], prep: Prepared, suggestions: list[Any]
    ) -> None:
        conv = session.get(Conversation, prep.refs["conversation_id"])
        if conv is None:
            return
        conv.ai_summary = output["summary"]
        conv.updated_at = now_utc()
        hub.publish_after_commit(
            session, "conversation.summary", {"conversation_id": conv.id, "job_id": job.id}
        )
