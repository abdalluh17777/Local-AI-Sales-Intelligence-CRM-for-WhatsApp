"""``proofread``: tidy a message; placeholders must survive byte-for-byte (else the original text is kept)."""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy.orm import Session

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
from app.ai.validation import dialect_hits, edit_ops, find_placeholders, placeholders_lost, word_diff

NO_REMARKS = ("لا توجد", "لا يوجد", "لا ملاحظات", "none", "None")
PURPOSE_MAX = {"opening": OPENING_MAX, "followup": OPENING_MAX, "reply": REPLY_MAX, "quick": REPLY_MAX}


def complete_changes(
    changes: list[dict[str, str]], real: list[dict[str, str]]
) -> tuple[list[dict[str, str]], str]:
    """An honest change list: when the model listed fewer changes than the texts really differ by,
    the list is rebuilt from the word diff, keeping the model's reason where it describes the same edit."""

    if len(changes) >= len(real):
        return changes, "model"

    def reason_for(op: dict[str, str]) -> str:
        for c in changes:
            a, b = c.get("from", "").strip(), c.get("to", "").strip()
            if (a and (a in op["from"] or op["from"] in a)) or (b and (b in op["to"] or op["to"] in b)):
                return c.get("reason") or "تصحيح"
        if not op["from"]:
            return "إضافة"
        if not op["to"]:
            return "حذف"
        return "تصحيح لغوي"

    return [{"from": op["from"], "to": op["to"], "reason": reason_for(op)} for op in real], "computed"


class Proofread(JobSpec):
    kind = "proofread"
    creative = False

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        text = str(inputs.get("text") or "").replace("\r\n", "\n")
        placeholders = [p for p in (inputs.get("placeholders") or []) if isinstance(p, str) and p]
        detected = find_placeholders(text)
        all_ph = list(dict.fromkeys([*placeholders, *detected]))
        purpose = inputs.get("purpose") or ""
        bundle = build_bundle(session, self.kind, question=text)
        user = "\n".join(
            [
                f"PURPOSE: {purpose or 'غير محدد'}",
                f"PLACEHOLDERS: {json.dumps(all_ph, ensure_ascii=False)}",
                fence("TEXT", text),
            ]
        )
        return finish_prep(
            Prepared(
                self.kind,
                user,
                bundle,
                refs={
                    k: inputs.get(k)
                    for k in ("company_id", "conversation_id", "template_id")
                    if inputs.get(k)
                },
                inputs={"text": text[:4000], "placeholders": all_ph, "purpose": purpose},
                ctx={"text": text, "placeholders": all_ph, "purpose": purpose},
            )
        )

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        original = prep.ctx["text"]
        corrected = clean_text(output.get("corrected_text"))
        lost = placeholders_lost(original, corrected, prep.ctx["placeholders"])
        if lost and can_retry:
            return Checked(
                output,
                ["placeholders_lost"],
                retry=(
                    "corrected_text changed or dropped these placeholders: "
                    + json.dumps(lost, ensure_ascii=False)
                    + ". Copy every placeholder exactly as it is in TEXT and return the whole JSON again."
                ),
            )
        dialect = dialect_hits(corrected) if not lost and prep.language != "en" else []
        if dialect and can_retry:
            return Checked(
                output,
                ["dialect"],
                retry=(
                    "corrected_text still has dialect words: "
                    + json.dumps(dialect, ensure_ascii=False)
                    + ". Rewrite them in Modern Standard Arabic (keep the meaning, the courtesy formulas and "
                    "every placeholder exactly) and return the whole JSON again."
                ),
            )
        flags: list[str] = [f"dialect:{w}" for w in dialect]
        tone_flags = [
            str(t).strip()
            for t in output.get("tone_flags") or []
            if str(t).strip() and not str(t).strip().startswith(NO_REMARKS)
        ]
        changes = [
            {"from": str(c.get("from", "")), "to": str(c.get("to", "")), "reason": str(c.get("reason", ""))}
            for c in output.get("changes") or []
            if isinstance(c, dict)
        ]
        result: dict[str, Any] = {
            "corrected_text": corrected,
            "changes": changes,
            "tone_flags": tone_flags,
            "structure_ok": bool(output.get("structure_ok")),
        }
        if lost:
            # Never hand back a text with broken variables: keep the author's text and say why.
            flags.append("placeholders_lost")
            result.update(
                corrected_text=original,
                changes=[],
                rejected_text=corrected,
                lost_placeholders=lost,
                tone_flags=unique([*tone_flags, "أعاد المدقق نصًا غيّر المتغيرات، فأُبقي النص الأصلي كما هو"]),
            )
        purpose = prep.ctx.get("purpose")
        guard = text_flags(
            result["corrected_text"],
            prep,
            max_len=PURPOSE_MAX.get(purpose),
            first_message=purpose == "opening",
            check_numbers=False,
            require_arabic=False,
        )
        for f in guard:
            if f.startswith("forbidden:"):
                result["tone_flags"].append(f"عبارة ممنوعة: «{f.split(':', 1)[1]}»")
            elif f == "link":
                result["tone_flags"].append("رابط في رسالة أولى")
            elif f == "too_long":
                result["tone_flags"].append("النص أطول من الحد المسموح")
        result["tone_flags"] = unique(result["tone_flags"])
        flags += guard
        result["flags"] = unique(flags)
        result["diff"] = word_diff(original, result["corrected_text"])
        result["changed"] = result["corrected_text"] != original
        result["changes"], result["changes_source"] = complete_changes(
            result["changes"], edit_ops(original, result["corrected_text"])
        )
        return Checked(result, result["flags"])

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        payload = {"original": prep.ctx["text"], "text": output["corrected_text"], **output}
        return [
            SuggestionDraft(
                "proofread",
                payload,
                conversation_id=prep.refs.get("conversation_id"),
                company_id=prep.refs.get("company_id"),
            )
        ]
