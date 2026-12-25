"""``email_draft``: one business e-mail (subject, plain text, light Markdown) for a company/contact.

Same guardrails as the WhatsApp drafts: facts from memory only, forbidden phrases, unsupported numbers,
internal «داخلي» lines never leak, no unsupported claims (approvals, guarantees, discounts...), no links in an
opening e-mail. The Markdown is made HTML-safe (tags are removed). Stored as one ``email`` suggestion.
"""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai import policy
from app.ai.bundler import build_bundle
from app.ai.jobs.base import (
    INTERNAL_LEAK,
    INTERNAL_RETRY,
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
    sender_name,
    text_flags,
    unique,
    unsupported_claims,
)
from app.models.deals import Deal, Quote
from app.models.whatsapp import Conversation

PURPOSES = ("opening", "followup", "quote", "custom")
SUBJECT_MAX = 120
BODY_MAX = 2000
_TAG = re.compile(r"<[^>\n]{0,200}>")
_SCRIPTISH = re.compile(r"javascript:|data:text/html", re.I)


def safe_markdown(text: str) -> str:
    """Markdown without raw HTML (tags removed, script URLs neutralised): safe to render in the browser."""

    text = _TAG.sub("", text or "")
    return _SCRIPTISH.sub("", text).strip()


def _quote_lines(session: Session, company_id: str) -> str:
    row = session.execute(
        select(Quote, Deal)
        .join(Deal, Deal.id == Quote.deal_id)
        .where(Deal.company_id == company_id)
        .order_by(Quote.created_at.desc())
        .limit(1)
    ).first()
    if row is None:
        return ""
    quote, deal = row
    totals = {**(quote.totals_json or {}), **(quote.meta_json or {})}
    lines = [f"رقم العرض: {quote.number}", f"الصفقة: {deal.title}"]
    if deal.plan:
        lines.append(f"الخطة: {deal.plan}")
    if totals.get("total_sar") is not None:
        lines.append(
            f"الإجمالي: {totals['total_sar']:,.2f} ر.س" + (" شامل الضريبة" if totals.get("vat_sar") else "")
        )
    if totals.get("valid_until"):
        lines.append(f"صالح حتى: {totals['valid_until']}")
    return "\n".join(lines)


class EmailDraft(JobSpec):
    kind = "email_draft"
    creative = True

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        company = get_company(session, inputs.get("company_id"))
        assert company is not None
        contact = get_contact(session, inputs.get("contact_id"))
        purpose = inputs.get("purpose") if inputs.get("purpose") in PURPOSES else "custom"
        instructions = str(inputs.get("instructions") or "").strip()[:2000]
        conv = None
        if contact is not None:
            conv = session.scalars(
                select(Conversation)
                .where(Conversation.contact_id == contact.id)
                .order_by(Conversation.updated_at.desc())
                .limit(1)
            ).first()
        bundle = build_bundle(
            session,
            self.kind,
            company=company,
            contact=contact,
            conversation=conv,
            question=instructions or None,
            intent="wants_price" if purpose == "quote" else None,
        )
        quote = _quote_lines(session, company.id) if purpose == "quote" else ""
        who = "غير محدد"
        if contact is not None:
            who = contact.full_name + (f" — {contact.role}" if contact.role else "")
        lines = [
            f"PURPOSE: {purpose}",
            f"SENDER: {sender_name(session, actor_user_id)}",
            f"COMPANY: {company.name}",
            f"CONTACT: {who}",
        ]
        if quote:
            lines.append(fence("QUOTE", quote))
        if instructions:
            lines.append(fence("INSTRUCTIONS", instructions))
        if bundle.messages_text and bundle.messages_in_user:
            lines.append(fence("THREAD", bundle.messages_text))
        return finish_prep(
            Prepared(
                self.kind,
                "\n".join(lines),
                bundle,
                refs={"company_id": company.id, "contact_id": contact.id if contact else None},
                inputs={
                    "company_id": company.id,
                    "contact_id": contact.id if contact else None,
                    "purpose": purpose,
                    "instructions": instructions,
                },
                ctx={"purpose": purpose, "quote": quote},
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        purpose = prep.ctx.get("purpose")
        subject = clean_text(output.get("subject")).replace("\n", " ")
        body = clean_text(output.get("body_text"))
        markdown = safe_markdown(clean_text(output.get("body_markdown"))) or body
        cited = clean_text(output.get("cited_fact"))
        flags = text_flags(body, prep, max_len=BODY_MAX, first_message=purpose == "opening")
        flags += [f for f in text_flags(subject, prep, max_len=SUBJECT_MAX) if f != "not_arabic"]
        if cited and prep.evidence is not None and not prep.evidence.supports(cited):
            quote = prep.ctx.get("quote") or ""
            if not (quote and cited in quote):
                flags.append("uncited")
        claims = unsupported_claims(session, f"{subject}\n{body}", prep)
        if INTERNAL_LEAK in flags and can_retry:
            return Checked(output, [INTERNAL_LEAK], retry=INTERNAL_RETRY)
        if claims and can_retry:
            return Checked(output, [UNSUPPORTED_CLAIM], retry=claim_retry(claims))
        if claims:
            flags.append(UNSUPPORTED_CLAIM)
        result: dict[str, Any] = {
            "subject": subject[:SUBJECT_MAX],
            "body_text": body,
            "body_markdown": markdown,
            "cited_fact": cited,
            "purpose": purpose,
            "length": len(body),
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
                "email",
                {"source": "email_draft", "text": output["body_text"], **output},
                company_id=prep.refs.get("company_id"),
                contact_id=prep.refs.get("contact_id"),
            )
        ]
