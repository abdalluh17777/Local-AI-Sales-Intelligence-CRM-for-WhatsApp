"""``contact_extract``: people, phones and e-mails from a pasted text (quick-add paste box)."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.ai.jobs.base import (
    Checked,
    JobSpec,
    Prepared,
    SuggestionDraft,
    clean_text,
    fence,
    finish_prep,
    get_company,
)
from app.ai.jobs.reply_triage import existing_channels
from app.ai.validation import Evidence
from app.core.normalize import is_valid_email, normalize_email, normalize_phone, split_multi_phone


class ContactExtract(JobSpec):
    kind = "contact_extract"
    creative = False

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        text = str(inputs.get("text") or "").replace("\r\n", "\n")
        company = get_company(session, inputs.get("company_id"), required=False)
        user = (f"COMPANY: {company.name}\n" if company else "") + fence("TEXT", text)
        return finish_prep(
            Prepared(
                self.kind,
                user,
                None,
                refs={"company_id": company.id if company else None},
                inputs={"text": text[:8000], "company_id": company.id if company else None},
                ctx={"text": text},
                evidence=Evidence(text),
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        contacts = []
        flags: list[str] = []
        source = prep.ctx["text"]
        for c in output.get("contacts") or []:
            name = clean_text(c.get("name"))
            phones: list[str] = []
            for p in c.get("phones") or []:
                for piece in split_multi_phone(clean_text(p)) or [clean_text(p)]:
                    if piece and piece not in phones:
                        phones.append(piece)
            emails = [
                normalize_email(clean_text(e))
                for e in c.get("emails") or []
                if is_valid_email(normalize_email(clean_text(e)))
            ]
            if not (name or phones or emails):
                continue
            item_flags = []
            if name and prep.evidence is not None and not prep.evidence.supports(name, threshold=0.5):
                item_flags.append("name_not_in_text")
            digits_source = "".join(ch for ch in source if ch.isdigit())
            for p in phones:
                if "".join(ch for ch in p if ch.isdigit())[-7:] not in digits_source:
                    item_flags.append("phone_not_in_text")
            conf = c.get("confidence")
            conf = float(conf) if isinstance(conf, (int, float)) and not isinstance(conf, bool) else 0.5
            item = {
                "name": name,
                "role": clean_text(c.get("role")) or None,
                "phones": phones,
                "phones_e164": [e for e in (normalize_phone(p) for p in phones) if e],
                "emails": emails,
                "confidence": max(0.0, min(1.0, conf)),
                "flags": item_flags,
            }
            item["existing"] = existing_channels(session, item)
            contacts.append(item)
            flags += item_flags
        result = {"contacts": contacts, "flags": sorted(set(flags))}
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        return [
            SuggestionDraft(
                "contact",
                {
                    "source": "contact_extract",
                    "new_contact": c,
                    "confidence": c["confidence"],
                    "existing": c["existing"],
                },
                company_id=prep.refs.get("company_id"),
            )
            for c in output["contacts"]
        ]
