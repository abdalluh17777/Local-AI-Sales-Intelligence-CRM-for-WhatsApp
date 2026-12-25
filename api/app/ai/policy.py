"""The policy of AI texts: ONE rule decides what every job may
offer and what may be used without a person editing it; mirrored in the web
(``web/src/features/shared-wa/aiPolicy.ts``).

* **Hard flags** -> the text is never stored as a suggestion (the job output keeps it, listed under
  ``rejected_by_policy``, for the audit) and never used: ``forbidden:<phrase>``, ``placeholders_lost``,
  ``internal_leak``, ``unsupported_claim``, ``empty`` and ``link`` (jobs only raise ``link`` for a first
  message: a conversation without an earlier outbound message, an opening, a first e-mail, a hook).
* **Soft flags** -> stored and shown with an Arabic chip, but a person must edit the text before it is used
  (``needs_edit``; accepting it unchanged answers 409 ``edit_required``): ``too_long``, ``uncited``,
  ``no_identity``, ``no_opt_out_hint``, ``not_arabic``, ``question``, ``dialect:<word>``,
  ``unsupported_number:<n>``.
* **Informational flags** describe the analysis, not the text: ``opt_out``, ``ungrounded_entity``, and the
  contact-extraction checks (no effect).

A text that goes out **without** a person editing it (the campaign ``{{ ai_hook }}`` sentence) is usable
only when it has neither a hard nor a soft flag (``usable_unedited``): «uncited» or a number from nowhere
drops it. Every flag a job can raise must be classified here (``classify``); ``tests/test_ai_policy.py``
scans the jobs for flag literals and fails on an unclassified one, and checks every flag against every job.

Proofreading is the exception: its text is the author's own text corrected (the original comes back when
placeholders were lost), so its flags are advice shown in the diff, not a gate.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any, Literal

HARD_FLAGS = frozenset({"placeholders_lost", "internal_leak", "unsupported_claim", "link", "empty"})
HARD_PREFIXES = ("forbidden:",)
SOFT_FLAGS = frozenset({"too_long", "uncited", "no_identity", "no_opt_out_hint", "not_arabic", "question"})
SOFT_PREFIXES = ("dialect:", "unsupported_number:")
# about the analysis or a suggested contact, not a customer-facing text
INFORMATIONAL_FLAGS = frozenset({"opt_out", "ungrounded_entity", "name_not_in_text", "phone_not_in_text"})

# suggestion kinds whose text the policy gates (proofread keeps the author's text; summaries are internal)
GATED_KINDS = frozenset({"reply", "opening", "variant", "email"})

FlagClass = Literal["hard", "soft", "info"]


def classify(flag: str) -> FlagClass | None:
    """``hard`` / ``soft`` / ``info``, or None for a flag this policy does not know (a test fails on it)."""

    if flag in HARD_FLAGS or flag.startswith(HARD_PREFIXES):
        return "hard"
    if flag in SOFT_FLAGS or flag.startswith(SOFT_PREFIXES):
        return "soft"
    if flag in INFORMATIONAL_FLAGS:
        return "info"
    return None


def _flags(flags: Iterable[Any] | None) -> list[str]:
    return [str(f) for f in (flags or []) if str(f)]


def hard_flags(flags: Iterable[Any] | None) -> list[str]:
    return [f for f in _flags(flags) if classify(f) == "hard"]


def soft_flags(flags: Iterable[Any] | None) -> list[str]:
    return [f for f in _flags(flags) if classify(f) == "soft"]


def offerable(flags: Iterable[Any] | None) -> bool:
    """False when a hard flag is present: the text is never offered as a suggestion."""

    return not hard_flags(flags)


def needs_edit(flags: Iterable[Any] | None) -> bool:
    """True when a soft flag is present: offered, but «استخدم» waits for an edited text."""

    return bool(soft_flags(flags))


def blocking_unedited(flags: Iterable[Any] | None) -> list[str]:
    """The flags that keep a text from being used without a person editing it (hard + soft)."""

    return [f for f in _flags(flags) if classify(f) in ("hard", "soft")]


def usable_unedited(flags: Iterable[Any] | None) -> bool:
    """True when a text may go out as written, with nobody rewriting it (the campaign hook sentence)."""

    return not blocking_unedited(flags)


def mark(item: dict[str, Any]) -> dict[str, Any]:
    """Annotate one generated text (``item["flags"]``) with ``offerable`` and ``needs_edit``."""

    flags = item.get("flags") or []
    item["offerable"] = offerable(flags)
    item["needs_edit"] = needs_edit(flags)
    return item


def rejected(items: Iterable[dict[str, Any]], key: str) -> list[dict[str, Any]]:
    """``rejected_by_policy`` entries for the job output: which texts were held back and why."""

    out = []
    for i, item in enumerate(items):
        hard = hard_flags(item.get("flags"))
        if hard:
            out.append({"index": i, key: item.get(key), "flags": hard})
    return out
