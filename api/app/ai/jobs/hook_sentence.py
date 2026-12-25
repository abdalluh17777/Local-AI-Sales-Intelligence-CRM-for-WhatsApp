"""``hook_sentence``: one personal opening sentence ({{ai_hook}}) from the company's own research fields."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.ai import policy
from app.ai.bundler import build_bundle
from app.ai.jobs.base import (
    Checked,
    JobSpec,
    Prepared,
    SuggestionDraft,
    clean_text,
    finish_prep,
    get_company,
    get_contact,
    text_flags,
    unique,
)
from app.ai.validation import _content_words, _stem

HOOK_MAX = 200


class HookSentence(JobSpec):
    kind = "hook_sentence"
    creative = True

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        company = get_company(session, inputs.get("company_id"))
        contact = get_contact(session, inputs.get("contact_id"))
        assert company is not None
        bundle = build_bundle(session, self.kind, company=company, contact=contact)
        user = (
            "COMPANY and CONTACT are in MEMORY. Write the hook sentence for this company.\n"
            f"COMPANY NAME: {company.name}"
        )
        return finish_prep(
            Prepared(
                self.kind,
                user,
                bundle,
                refs={"company_id": company.id, "contact_id": contact.id if contact else None},
                inputs={"company_id": company.id, "contact_id": contact.id if contact else None},
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        sentence = " ".join(clean_text(output.get("sentence")).split())
        cited_field = clean_text(output.get("cited_field"))
        flags = text_flags(sentence, prep, max_len=HOOK_MAX, first_message=True)
        fields = prep.bundle.company_fields if prep.bundle else {}
        value = fields.get(cited_field)
        if value is None:
            # tolerate a label written slightly differently
            value = next(
                (v for k, v in fields.items() if cited_field and (cited_field in k or k in cited_field)), None
            )
        if value is None:
            flags.append("uncited")
        else:
            fact_words = {_stem(w) for w in _content_words(value) if len(w) >= 3}
            if not any(_stem(w) in fact_words for w in _content_words(sentence)):
                flags.append("uncited")
        if "؟" in sentence or "?" in sentence:
            flags.append("question")
        if not sentence:
            flags.append("empty")
        result: dict[str, Any] = {"sentence": sentence, "cited_field": cited_field, "flags": unique(flags)}
        policy.mark(result)
        if not result["offerable"]:
            # kept for the audit, never offered
            result["rejected_by_policy"] = [{"index": 0, "flags": policy.hard_flags(result["flags"])}]
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        if not prep.ctx.get("store_suggestion", True) or not output.get("sentence"):
            return []
        if not policy.offerable(output.get("flags")):
            return []  # the shared offer policy: hard flags are never offered
        return [
            SuggestionDraft(
                "opening",
                {"type": "hook", "text": output["sentence"], **output},
                company_id=prep.refs.get("company_id"),
                contact_id=prep.refs.get("contact_id"),
            )
        ]
