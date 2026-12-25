"""``opening_drafts``: three first-contact drafts (direct / project-based / handover-problem based)."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.ai import policy
from app.ai.bundler import build_bundle, is_internal
from app.ai.jobs.base import (
    INTERNAL_LEAK,
    INTERNAL_RETRY,
    OPENING_MAX,
    UNSUPPORTED_CLAIM,
    Checked,
    JobSpec,
    Prepared,
    SuggestionDraft,
    claim_retry,
    clean_text,
    finish_prep,
    get_company,
    get_contact,
    opening_flags,
    sender_name,
    text_flags,
    unique,
    unsupported_claims,
)
from app.ai.memory import active_docs, doc_body
from app.ai.validation import Evidence

STYLES = ["مباشرة", "مبنية على المشروع", "مبنية على مشكلة التسليمات"]


class OpeningDrafts(JobSpec):
    kind = "opening_drafts"
    creative = True

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        company = get_company(session, inputs.get("company_id"))
        contact = get_contact(session, inputs.get("contact_id"))
        assert company is not None
        referrer = str(inputs.get("referrer_name") or "").strip()
        sender = str(inputs.get("sender_name") or "").strip() or sender_name(session, actor_user_id)
        bundle = build_bundle(session, self.kind, company=company, contact=contact)
        contact_line = "غير معروف"
        if contact is not None:
            contact_line = contact.full_name + (f" — {contact.role}" if contact.role else "")
        lines = [
            f"SENDER: {sender}",
            f"COMPANY NAME: {company.name}",
            f"CONTACT: {contact_line}",
            f"REFERRER: {referrer or 'لا يوجد'}",
            "COMPANY FIELDS: "
            + "، ".join(f"«{label}»" for label in bundle.company_fields if not is_internal(label)),
            "Return the three drafts in this order of style: " + "، ".join(STYLES) + ".",
        ]
        return finish_prep(
            Prepared(
                self.kind,
                "\n".join(lines),
                bundle,
                refs={"company_id": company.id, "contact_id": contact.id if contact else None},
                inputs={
                    "company_id": company.id,
                    "contact_id": contact.id if contact else None,
                    "referrer_name": referrer or None,
                    "sender_name": sender,
                },
                ctx={
                    "sender": sender,
                    "referrer": referrer,
                    "company_notes": [
                        doc_body(d) for d in active_docs(session, ["company_note"], company_id=company.id)
                    ],
                },
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        drafts_in = [d for d in output.get("drafts") or [] if isinstance(d, dict)]
        # the cited fact must come from the COMPANY section (fields and team notes), not from the examples
        fields = prep.bundle.company_fields if prep.bundle else {}
        company_evidence = Evidence(*fields.values(), *prep.ctx.get("company_notes", []))
        drafts: list[dict[str, Any]] = []
        used: set[str] = set()
        all_flags: list[str] = []
        claim_sentences: list[str] = []
        for d in drafts_in[:3]:
            style = d.get("style") if d.get("style") in STYLES and d.get("style") not in used else None
            if style is None:
                style = next(s for s in STYLES if s not in used)
            used.add(style)
            text = clean_text(d.get("text"))
            cited_fact = clean_text(d.get("cited_fact"))
            flags = text_flags(text, prep, max_len=OPENING_MAX, first_message=True) + opening_flags(text)
            if not company_evidence.supports(cited_fact):
                flags.append("uncited")
            claims = unsupported_claims(session, text, prep)
            if claims:
                flags.append(UNSUPPORTED_CLAIM)
                claim_sentences += claims
            draft = {
                "style": style,
                "text": text,
                "cited_field": clean_text(d.get("cited_field")),
                "cited_fact": cited_fact,
                "length": len(text),
                "flags": unique(flags),
            }
            if claims:
                draft["claims"] = claims
            drafts.append(policy.mark(draft))
            all_flags += flags
        drafts.sort(key=lambda d: STYLES.index(d["style"]))
        result: dict[str, Any] = {"drafts": drafts, "flags": unique(all_flags)}
        held = policy.rejected(drafts, "style")
        if held:
            result["rejected_by_policy"] = held  # kept for the audit, never offered
        if INTERNAL_LEAK in all_flags and can_retry:
            return Checked(result, result["flags"], retry=INTERNAL_RETRY)
        if claim_sentences and can_retry:
            return Checked(result, result["flags"], retry=claim_retry(claim_sentences))
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        return [
            SuggestionDraft(
                "opening",
                {"type": "draft", **d},
                company_id=prep.refs.get("company_id"),
                contact_id=prep.refs.get("contact_id"),
            )
            for d in output["drafts"]
            # the shared offer policy: a forbidden phrase, an internal line, an unsupported claim or
            # a link is never offered; soft flags (uncited, too long...) are offered but must be edited
            if policy.offerable(d.get("flags"))
        ]
