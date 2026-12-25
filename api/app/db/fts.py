"""FTS5 search over companies, contacts and messages, maintained by service code (not triggers).

Text is normalised in Python (``app.core.normalize.normalize_search`` via ``fts_text`` / ``fts_query``, the
same rules on both sides) before indexing and querying, so Arabic spelling variants (أ/إ/آ -> ا, ى -> ي,
ة -> ه, diacritics, Arabic-Indic digits) and the definite article (``الرياض`` ~ ``رياض``) match.
Phone channels are indexed in E.164 digits, local ``05...`` and national forms.
``research_json`` contributes its VALUES only (``research_search_text``): its keys are spreadsheet column
headers shared by every imported company, and URLs, e-mail addresses, numbers, dates and yes/no flags are
noise.

Call ``reindex_company`` / ``reindex_contact`` / ``index_message`` after creating or changing a row (in the
same transaction) and ``delete_*`` before deleting one. After changing the rules here or in ``fts_text`` /
``fts_query``, rebuild the index (``python -m app.cli reindex``) so stored rows follow the new rules.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.normalize import (
    fts_query,
    fts_text,
    is_blank,
    normalize_email,
    normalize_phone,
    normalize_search,
    normalize_text,
    normalize_url_domain,
    phone_search_forms,
    split_multi_phone,
)

TOKENIZER = "unicode61 remove_diacritics 2"

FTS_TABLES = {
    "companies_fts": ("company_id", "name_normalized", "city", "research_text"),
    "contacts_fts": ("contact_id", "name_normalized", "role", "channels"),
    "messages_fts": ("message_id", "body_normalized"),
}

SEARCH_KINDS = ("companies", "contacts", "messages")


def create_statements() -> list[str]:
    """DDL for the FTS tables (the 0001 migration inlines the same statements)."""

    out = []
    for table, cols in FTS_TABLES.items():
        col_sql = ", ".join([f"{cols[0]} UNINDEXED", *cols[1:]])
        out.append(
            f"CREATE VIRTUAL TABLE IF NOT EXISTS {table} USING fts5({col_sql}, tokenize='{TOKENIZER}')"
        )
    return out


# --------------------------------------------------------------------------------------------------------
# Text builders
# --------------------------------------------------------------------------------------------------------
RESEARCH_VALUE_MAX_CHARS = 500  # one research value never dominates the column (bm25) with an evidence blob

_URL_IN_TEXT = re.compile(r"(?:[a-z][a-z0-9+.-]*://|\bwww\.)\S+", re.IGNORECASE)
_BARE_URL = re.compile(r"[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/?#:]\S*)?", re.IGNORECASE)
_EMAIL_IN_TEXT = re.compile(r"[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+", re.IGNORECASE)
_DATE_IN_TEXT = re.compile(
    r"(?<!\d)(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}"
    r"(?:[t ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?"
    r"|\d{1,2}/\d{1,2}/\d{4})(?!\d)",
    re.IGNORECASE,
)
_LETTER = re.compile(r"[^\W\d_]")
_WORDS = re.compile(r"\w+")


def _flag_key(value: str) -> str:
    return " ".join(_WORDS.findall(normalize_search(value)))


# yes/no and "unknown" markers: present in most rows, they would match everything
_FLAG_VALUES = frozenset(
    _flag_key(v)
    for v in (
        "نعم|لا|صح|خطأ|yes|no|true|false|y|n|ok|none|null|nan|n/a"
        "|غير مثبت|غير متوفر|غير معروف|غير محدد|لا يوجد|لا ينطبق"
    ).split("|")
)


def _research_value_text(value: Any) -> str:
    """The searchable part of one research value, or ``""`` when nothing in it is worth indexing."""

    if isinstance(value, (bool, int, float)) or is_blank(value):
        return ""  # flags and numbers (scores, IDs, counts)
    raw = normalize_text(value)
    if _BARE_URL.fullmatch(raw):
        return ""  # a whole value that is a URL without a scheme («mada.example/contact»)
    cleaned = _DATE_IN_TEXT.sub(" ", _EMAIL_IN_TEXT.sub(" ", _URL_IN_TEXT.sub(" ", raw)))
    cleaned = " ".join(cleaned.split())
    if not _LETTER.search(cleaned):
        return ""  # numeric-only: phones, licence numbers, percentages, what is left of a date
    if _flag_key(cleaned) in _FLAG_VALUES:
        return ""
    if len(cleaned) > RESEARCH_VALUE_MAX_CHARS:
        cut = cleaned[:RESEARCH_VALUE_MAX_CHARS]
        cleaned = cut.rsplit(" ", 1)[0] if " " in cut else cut  # no half word at the end
    return cleaned


def research_search_text(value: Any) -> str:
    """Searchable text of ``research_json`` (any nesting): the meaningful VALUES only.

    Keys are never indexed (they are the workbook's column headers, identical for every imported company);
    keys starting with ``_`` (internal state such as ``_intake_pending``) are skipped with everything under
    them. Each value loses its URLs, e-mail addresses and dates; numeric-only values and yes/no / unknown
    flags are skipped; what remains is capped at ``RESEARCH_VALUE_MAX_CHARS``. The company's own website
    domain, e-mail and phones are indexed from their columns (``company_columns``).
    """

    parts: list[str] = []

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                if not str(k).startswith("_"):
                    walk(v)
        elif isinstance(node, (list, tuple)):
            for v in node:
                walk(v)
        else:
            piece = _research_value_text(node)
            if piece:
                parts.append(piece)

    walk(value)
    return " ".join(parts)


def _phone_forms(raw: Any) -> list[str]:
    forms: list[str] = []
    for piece in split_multi_phone(raw):
        forms += phone_search_forms(normalize_phone(piece))
    return forms


def company_columns(company: Any) -> tuple[str, str, str]:
    name = fts_text(company.name, company.legal_name)
    city = fts_text(company.city, company.region)
    research = fts_text(
        research_search_text(company.research_json),
        company.type,
        company.targeting_decision,
        company.notes_summary,
        normalize_email(company.general_email),
        normalize_url_domain(company.website),
        " ".join(_phone_forms(company.general_phone)),
    )
    return name, city, research


def contact_columns(contact: Any) -> tuple[str, str, str]:
    channel_bits: list[str] = []
    for ch in getattr(contact, "channels", None) or []:
        if ch.value_e164:
            channel_bits += phone_search_forms(ch.value_e164)
        elif ch.value_normalized:
            channel_bits.append(ch.value_normalized)
        else:
            channel_bits.append(ch.value_raw)
        if ch.wa_business_name:
            channel_bits.append(ch.wa_business_name)
    return fts_text(contact.full_name), fts_text(contact.role), fts_text(" ".join(channel_bits))


# --------------------------------------------------------------------------------------------------------
# Maintenance
# --------------------------------------------------------------------------------------------------------
def reindex_company(session: Session, company: Any) -> None:
    name, city, research = company_columns(company)
    session.execute(text("DELETE FROM companies_fts WHERE company_id = :id"), {"id": company.id})
    session.execute(
        text(
            "INSERT INTO companies_fts (company_id, name_normalized, city, research_text) "
            "VALUES (:id, :name, :city, :research)"
        ),
        {"id": company.id, "name": name, "city": city, "research": research},
    )


def delete_company(session: Session, company_id: str) -> None:
    session.execute(text("DELETE FROM companies_fts WHERE company_id = :id"), {"id": company_id})


def reindex_contact(session: Session, contact: Any) -> None:
    name, role, channels = contact_columns(contact)
    session.execute(text("DELETE FROM contacts_fts WHERE contact_id = :id"), {"id": contact.id})
    session.execute(
        text(
            "INSERT INTO contacts_fts (contact_id, name_normalized, role, channels) "
            "VALUES (:id, :name, :role, :channels)"
        ),
        {"id": contact.id, "name": name, "role": role, "channels": channels},
    )


def delete_contact(session: Session, contact_id: str) -> None:
    session.execute(text("DELETE FROM contacts_fts WHERE contact_id = :id"), {"id": contact_id})


def index_message(session: Session, message: Any) -> None:
    """(Re)index a message: its body plus the transcript of a voice note (``raw_json.transcript``)."""

    session.execute(text("DELETE FROM messages_fts WHERE message_id = :id"), {"id": message.id})
    raw = getattr(message, "raw_json", None)
    transcript = raw.get("transcript") if isinstance(raw, dict) else None
    parts = [message.body or "", transcript if isinstance(transcript, str) else ""]
    body = fts_text(" ".join(p for p in parts if p))
    if body:
        session.execute(
            text("INSERT INTO messages_fts (message_id, body_normalized) VALUES (:id, :body)"),
            {"id": message.id, "body": body},
        )


def delete_message(session: Session, message_id: str) -> None:
    session.execute(text("DELETE FROM messages_fts WHERE message_id = :id"), {"id": message_id})


def rebuild_all(session: Session) -> dict[str, int]:
    """Re-create every FTS row from the base tables (after an import or a restore)."""

    from app.models import Company, Contact, Message

    for table in FTS_TABLES:
        session.execute(text(f"DELETE FROM {table}"))
    counts = {"companies": 0, "contacts": 0, "messages": 0}
    for company in session.scalars(select(Company)):
        reindex_company(session, company)
        counts["companies"] += 1
    for contact in session.scalars(select(Contact)):
        reindex_contact(session, contact)
        counts["contacts"] += 1
    for message in session.scalars(select(Message)):
        index_message(session, message)
        counts["messages"] += 1
    return counts


# --------------------------------------------------------------------------------------------------------
# Querying
# --------------------------------------------------------------------------------------------------------
_RANK = {
    "companies_fts": "bm25(companies_fts, 0.0, 10.0, 3.0, 1.0)",
    "contacts_fts": "bm25(contacts_fts, 0.0, 10.0, 2.0, 4.0)",
    "messages_fts": "bm25(messages_fts, 0.0, 1.0)",
}
_ID_COL = {"companies_fts": "company_id", "contacts_fts": "contact_id", "messages_fts": "message_id"}


def match_ids(session: Session, table: str, q: Any, limit: int = 1000) -> list[str]:
    """IDs matching ``q`` in ``table`` (companies_fts / contacts_fts / messages_fts), best first."""

    match = fts_query(q)
    if not match:
        return []
    rows = session.execute(
        text(f"SELECT {_ID_COL[table]} FROM {table} WHERE {table} MATCH :m ORDER BY {_RANK[table]} LIMIT :n"),
        {"m": match, "n": limit},
    )
    return [r[0] for r in rows]


def search(session: Session, q: Any, kinds: Iterable[str] = SEARCH_KINDS, limit: int = 20) -> dict[str, list]:
    """Grouped FTS search. Companies/contacts: ranked id lists. Messages: ``[{"id", "snippet"}]``.

    Message snippets come from the normalised body with matches wrapped in ``<mark>``/``</mark>``; the indexed
    text never contains ``<`` or ``>``, so those two tags are the only markup in a snippet.
    """

    kinds = [k for k in kinds if k in SEARCH_KINDS]
    result: dict[str, list] = {k: [] for k in kinds}
    match = fts_query(q)
    if not match:
        return result
    if "companies" in kinds:
        result["companies"] = match_ids(session, "companies_fts", q, limit)
    if "contacts" in kinds:
        result["contacts"] = match_ids(session, "contacts_fts", q, limit)
    if "messages" in kinds:
        rows = session.execute(
            text(
                "SELECT message_id, snippet(messages_fts, 1, '<mark>', '</mark>', '…', 12) FROM messages_fts "
                f"WHERE messages_fts MATCH :m ORDER BY {_RANK['messages_fts']} LIMIT :n"
            ),
            {"m": match, "n": limit},
        )
        result["messages"] = [{"id": r[0], "snippet": r[1]} for r in rows]
    return result
