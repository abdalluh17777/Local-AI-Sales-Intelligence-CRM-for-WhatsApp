"""Shared pieces of the AI jobs: prompt/schema loading, the job spec interface and text guardrail flags."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app.ai.bundler import Bundle
from app.ai.validation import (
    DEFAULT_CLAIM_WORDS,
    ClaimChecker,
    Evidence,
    competitor_hits,
    forbidden_hits,
    has_link,
    internal_leaks,
    is_arabic,
    parse_forbidden,
    western_digits,
)
from app.core.errors import AppError
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.identity import User
from app.models.whatsapp import Conversation
from app.services.settings import get_setting

AI_DIR = Path(__file__).resolve().parents[1]
PROMPTS_DIR = AI_DIR / "prompts"
SCHEMAS_DIR = AI_DIR / "schemas"

OPENING_MAX = 450
REPLY_MAX = 600
INTERNAL_LEAK = "internal_leak"
INTERNAL_RETRY = (
    "A text you wrote repeats information from lines marked «داخلي» (internal: risks, classification, "
    "the suggested sales action). Those are for the team only. Rewrite the texts without them and return "
    "the whole JSON again."
)
OPT_OUT_LINE = "وإن لم يكن الموضوع مناسبًا يكفي الرد بكلمة توقف."
UNSUPPORTED_CLAIM = "unsupported_claim"


def claim_retry(sentences: list[str]) -> str:
    quoted = "; ".join(f"«{s}»" for s in sentences[:6])
    return (
        "These sentences claim an approval, licence, certificate, guarantee, free offer or discount "
        f"that MEMORY does not state: {quoted}. Remove those claims (say only what MEMORY says; when "
        "MEMORY does not cover it, say it is not published or offer to confirm with the team) and "
        "return the whole JSON again."
    )


@dataclass(frozen=True)
class Prompt:
    name: str
    version: str
    text: str


@lru_cache(maxsize=64)
def load_prompt(name: str) -> Prompt:
    raw = (PROMPTS_DIR / f"{name}.md").read_text(encoding="utf-8").replace("\r\n", "\n")
    m = re.match(r"^version:\s*(\S+)\s*\n(?:---\s*\n)?", raw)
    if not m:
        raise RuntimeError(f"prompt {name} has no 'version:' header")
    return Prompt(name, m.group(1), raw[m.end() :].strip())


@lru_cache(maxsize=64)
def load_schema(name: str) -> dict[str, Any]:
    return json.loads((SCHEMAS_DIR / f"{name}.json").read_text(encoding="utf-8"))


def prompt_version(kind: str) -> str:
    return f"{kind}@{load_prompt(kind).version}/s{load_prompt('_system').version}"


def fence(tag: str, text: str) -> str:
    return f"<<<{tag}\n{(text or '').strip()}\n{tag}>>>"


@dataclass
class Prepared:
    """Everything a job needs after reading the database: prompts, bundle, refs and validation context."""

    kind: str
    user_prompt: str
    bundle: Bundle | None = None
    refs: dict[str, Any] = field(default_factory=dict)
    inputs: dict[str, Any] = field(default_factory=dict)
    ctx: dict[str, Any] = field(default_factory=dict)
    evidence: Evidence | None = None
    forbidden: list[str] = field(default_factory=list)
    language: str = "ar"


@dataclass
class Checked:
    output: dict[str, Any]
    flags: list[str] = field(default_factory=list)
    retry: str | None = None  # a correction message: the runner retries once with it


@dataclass
class SuggestionDraft:
    kind: str
    payload: dict[str, Any]
    conversation_id: str | None = None
    company_id: str | None = None
    contact_id: str | None = None


class JobSpec:
    """Base class of one AI job (``kind`` matches ``prompts/<kind>.md`` and ``schemas/<kind>.json``)."""

    kind: str = ""
    creative: bool = False  # True -> ai.temperature_drafts, else ai.temperature_structured

    def prepare(self, session: Session, inputs: dict[str, Any], actor_user_id: str | None) -> Prepared:
        raise NotImplementedError

    def check(self, session: Session, output: dict[str, Any], prep: Prepared, can_retry: bool) -> Checked:
        """Post-validate a schema-valid output. Return ``Checked(retry=...)`` (only when ``can_retry``) to ask
        the model once more with a correction message."""

        return Checked(output)

    def suggestions(self, output: dict[str, Any], prep: Prepared) -> list[SuggestionDraft]:
        return []

    def on_persist(
        self, session: Session, job: Any, output: dict[str, Any], prep: Prepared, suggestions: list[Any]
    ) -> None:
        """Extra writes in the job's write transaction (store a summary, notify...)."""


# --------------------------------------------------------------------------------------------------------
# Loading helpers
# --------------------------------------------------------------------------------------------------------
def get_company(session: Session, company_id: str | None, required: bool = True) -> Company | None:
    if not company_id:
        if required:
            raise AppError("company_required", "اختر شركة", 422)
        return None
    company = session.get(Company, company_id)
    if company is None:
        raise AppError("not_found", "الشركة غير موجودة", 404, {"id": company_id})
    return company


def get_contact(session: Session, contact_id: str | None) -> Contact | None:
    if not contact_id:
        return None
    contact = session.get(Contact, contact_id)
    if contact is None:
        raise AppError("not_found", "جهة الاتصال غير موجودة", 404, {"id": contact_id})
    return contact


def get_conversation(session: Session, conversation_id: str | None) -> Conversation:
    conv = session.get(Conversation, conversation_id) if conversation_id else None
    if conv is None:
        raise AppError("not_found", "المحادثة غير موجودة", 404, {"id": conversation_id})
    return conv


def sender_name(session: Session, actor_user_id: str | None) -> str:
    brand = get_setting(session, "brand") or {}
    name = str(brand.get("sender_name") or "").strip() if isinstance(brand, dict) else ""
    if not name and actor_user_id:
        user = session.get(User, actor_user_id)
        name = user.name if user else ""
    return name or "{{sender.name}}"


def finish_prep(prep: Prepared) -> Prepared:
    if prep.bundle is not None:
        prep.evidence = prep.evidence or prep.bundle.evidence
        prep.forbidden = parse_forbidden(prep.bundle.style_bodies)
        prep.language = prep.bundle.language
    elif not prep.forbidden:
        prep.forbidden = parse_forbidden([])
    return prep


# --------------------------------------------------------------------------------------------------------
# Guardrail flags for one generated text
# --------------------------------------------------------------------------------------------------------
def text_flags(
    text: str,
    prep: Prepared,
    *,
    max_len: int | None = None,
    first_message: bool = False,
    check_numbers: bool = True,
    require_arabic: bool = True,
) -> list[str]:
    flags: list[str] = []
    if max_len is not None and len(text) > max_len:
        flags.append("too_long")
    for phrase in forbidden_hits(text, prep.forbidden):
        flags.append(f"forbidden:{phrase}")
    # a competitor's name is a forbidden phrase (style memory «المنافسون») -- unless it is the customer's own
    # company or contact name («شركة تكامل للتطوير» is a lead, not a competitor)
    own = [
        *(prep.ctx.get("known_names") or []),
        *((prep.bundle.company_fields or {}).values() if prep.bundle else []),
    ]
    for name in competitor_hits(text, allow=" ".join(str(v) for v in own)):
        flags.append(f"forbidden:{name}")
    if first_message and has_link(text):
        flags.append("link")
    if require_arabic and prep.language != "en" and text.strip() and not is_arabic(text):
        flags.append("not_arabic")
    if check_numbers and prep.evidence is not None:
        for n in prep.evidence.unsupported_numbers(text):
            flags.append(f"unsupported_number:{n}")
    if prep.bundle is not None and internal_leaks(text, prep.bundle.internal_tokens):
        flags.append(INTERNAL_LEAK)  # a «داخلي» value reached a customer-facing text
    return flags


def claim_checker(session: Session, prep: Prepared) -> ClaimChecker | None:
    """The unsupported-claim checker of this job (claim words from the ``ai.claim_words`` setting)."""

    if prep.bundle is None:
        return None
    checker = prep.ctx.get("_claims")
    if checker is None:
        from app.ai.runtime import ai_settings

        words = ai_settings(session).get("claim_words") or list(DEFAULT_CLAIM_WORDS)
        checker = ClaimChecker([str(w) for w in words], prep.bundle.claim_texts)
        prep.ctx["_claims"] = checker
    return checker


def unsupported_claims(session: Session, text: str, prep: Prepared) -> list[str]:
    checker = claim_checker(session, prep)
    return checker.unsupported(text) if checker is not None and text else []


def opening_flags(text: str) -> list[str]:
    flags = []
    if "معمار" not in text and "معمار" not in text:
        flags.append("no_identity")
    if "توقف" not in text:
        flags.append("no_opt_out_hint")
    return flags


def clean_text(text: Any) -> str:
    return western_digits(str(text or "")).strip()


def unique(items: list[str]) -> list[str]:
    out: list[str] = []
    for i in items:
        if i not in out:
            out.append(i)
    return out
