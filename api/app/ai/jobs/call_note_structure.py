"""``call_note_structure``: structure a call transcript or memo. Whisper is not wired yet; the
endpoint accepts the transcript text directly."""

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
    text_flags,
    unique,
)
from app.ai.jobs.reply_triage import clean_contact, existing_channels
from app.ai.validation import Evidence

OUTCOMES = {
    "reached_decision_maker",
    "interested",
    "demo_booked",
    "callback",
    "not_interested",
    "wrong_person",
    "no_answer",
    "other",
}


class CallNoteStructure(JobSpec):
    kind = "call_note_structure"
    creative = False

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        transcript = str(inputs.get("transcript") or "").strip()
        company = get_company(session, inputs.get("company_id"), required=False)
        contact = get_contact(session, inputs.get("contact_id"))
        bundle = build_bundle(session, self.kind, company=company, contact=contact, question=transcript)
        prep = Prepared(
            self.kind,
            fence("TRANSCRIPT", transcript),
            bundle,
            refs={
                "company_id": company.id if company else None,
                "contact_id": contact.id if contact else None,
            },
            inputs={
                "transcript": transcript[:8000],
                "company_id": company.id if company else None,
                "contact_id": contact.id if contact else None,
            },
            ctx={"transcript": transcript},
        )
        finish_prep(prep)
        prep.evidence = Evidence(bundle.text, transcript)
        return prep

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        inter = output.get("interaction") or {}
        contacts = []
        for c in inter.get("contacts") or []:
            cleaned = clean_contact(c)
            if cleaned is None:
                if clean_text(c.get("name")):
                    contacts.append(
                        {
                            "name": clean_text(c.get("name")),
                            "role": clean_text(c.get("role")) or None,
                            "phones": [],
                            "phones_e164": [],
                            "emails": [],
                            "existing": [],
                        }
                    )
                continue
            cleaned["existing"] = existing_channels(session, cleaned)
            contacts.append(cleaned)
        summary = clean_text(output.get("summary"))
        flags = text_flags(summary, prep, max_len=600)
        result = {
            "interaction": {
                "outcome": inter.get("outcome") if inter.get("outcome") in OUTCOMES else "other",
                "next_action": clean_text(inter.get("next_action")),
                "contacts": contacts,
            },
            "summary": summary,
            "flags": unique(flags),
        }
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        refs = {"company_id": prep.refs.get("company_id"), "contact_id": prep.refs.get("contact_id")}
        out = [
            SuggestionDraft("summary", {"type": "call_notes", "text": output["summary"], **output}, **refs)
        ]
        for c in output["interaction"]["contacts"]:
            if c.get("phones") or c.get("emails"):
                out.append(
                    SuggestionDraft(
                        "contact",
                        {
                            "source": "call_note_structure",
                            "new_contact": c,
                            "confidence": 0.7,
                            "existing": c.get("existing", []),
                        },
                        company_id=refs["company_id"],
                    )
                )
        return out
