"""``template_variants``: three variants of a template with every placeholder preserved."""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy.orm import Session

from app.ai import policy
from app.ai.bundler import build_bundle
from app.ai.jobs.base import (
    OPENING_MAX,
    REPLY_MAX,
    Checked,
    JobSpec,
    Prepared,
    SuggestionDraft,
    clean_text,
    fence,
    finish_prep,
    text_flags,
    unique,
)
from app.ai.validation import find_placeholders, placeholders_lost, strip_placeholders
from app.core.errors import AppError
from app.models.campaigns import Template

LABELS = ["A", "B", "C"]
PLACEHOLDER_RENDERED_CHARS = 10


def rendered_length(text: str) -> int:
    return len(strip_placeholders(text).strip()) + PLACEHOLDER_RENDERED_CHARS * len(find_placeholders(text))


class TemplateVariants(JobSpec):
    kind = "template_variants"
    creative = True

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        template = None
        if inputs.get("template_id"):
            template = session.get(Template, inputs["template_id"])
            if template is None:
                raise AppError("not_found", "القالب غير موجود", 404, {"id": inputs["template_id"]})
        body = str(inputs.get("body") or (template.body if template else "")).replace("\r\n", "\n")
        if not body.strip():
            raise AppError("body_required", "أدخل نص القالب أو اختر قالبًا", 422)
        purpose = str(inputs.get("purpose") or (template.purpose if template else "opening"))
        bundle = build_bundle(session, self.kind, extra_keywords=body)
        user = "\n".join([f"PURPOSE: {purpose}", fence("TEMPLATE", body)])
        return finish_prep(
            Prepared(
                self.kind,
                user,
                bundle,
                refs={"template_id": template.id if template else None},
                inputs={
                    "template_id": template.id if template else None,
                    "body": body[:4000],
                    "purpose": purpose,
                },
                ctx={"body": body, "purpose": purpose},
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        body, purpose = prep.ctx["body"], prep.ctx["purpose"]
        limit = OPENING_MAX if purpose in ("opening", "followup") else REPLY_MAX
        variants, all_flags, lost_any = [], [], []
        for i, v in enumerate((output.get("variants") or [])[:3]):
            text = clean_text(v.get("body"))
            lost = placeholders_lost(body, text)
            flags = text_flags(text, prep, max_len=None, first_message=purpose == "opening")
            if rendered_length(text) > limit:
                flags.append("too_long")
            if lost:
                flags.append("placeholders_lost")
                lost_any.append({"label": LABELS[i], "lost": lost})
            variants.append(
                policy.mark(
                    {
                        "label": LABELS[i],
                        "body": text,
                        "note": clean_text(v.get("note")),
                        "lost_placeholders": lost,
                        "flags": unique(flags),
                    }
                )
            )
            all_flags += flags
        if lost_any and can_retry:
            return Checked(
                output,
                ["placeholders_lost"],
                retry="Some variants changed or dropped placeholders: "
                + json.dumps(lost_any, ensure_ascii=False)
                + ". Keep every placeholder of TEMPLATE exactly and return the whole JSON again.",
            )
        result: dict[str, Any] = {"variants": variants, "flags": unique(all_flags)}
        held = policy.rejected(variants, "label")
        if held:
            result["rejected_by_policy"] = held  # e.g. a variant that broke a placeholder: never offered
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        return [
            SuggestionDraft("variant", {"template_id": prep.refs.get("template_id"), "text": v["body"], **v})
            for v in output["variants"]
            if policy.offerable(v.get("flags"))  # the shared offer policy
        ]
