"""Global search (command palette): companies, contacts and messages via FTS5 with Arabic normalisation."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import fts
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.whatsapp import Message
from app.schemas.crm import SearchCompany, SearchContact, SearchMessage, SearchOut


def global_search(session: Session, q: str, kinds: list[str], limit: int = 20) -> SearchOut:
    hits = fts.search(session, q, kinds, limit)
    out = SearchOut()
    company_ids = hits.get("companies") or []
    if company_ids:
        rows = {c.id: c for c in session.scalars(select(Company).where(Company.id.in_(company_ids)))}
        out.companies = [
            SearchCompany(
                id=c.id, name=c.name, city=c.city, audit_class=c.audit_class, is_archived=c.is_archived
            )
            for cid in company_ids
            if (c := rows.get(cid)) is not None
        ]
    contact_ids = hits.get("contacts") or []
    if contact_ids:
        rows_c = {c.id: c for c in session.scalars(select(Contact).where(Contact.id.in_(contact_ids)))}
        company_names = dict(
            session.execute(
                select(Company.id, Company.name).where(
                    Company.id.in_({c.company_id for c in rows_c.values() if c.company_id})
                )
            ).all()
        )
        out.contacts = [
            SearchContact(
                id=c.id,
                full_name=c.full_name,
                company_id=c.company_id,
                company_name=company_names.get(c.company_id) if c.company_id else None,
                role=c.role,
            )
            for cid in contact_ids
            if (c := rows_c.get(cid)) is not None
        ]
    message_hits = hits.get("messages") or []
    if message_hits:
        ids = [h["id"] for h in message_hits]
        rows_m = {m.id: m for m in session.scalars(select(Message).where(Message.id.in_(ids)))}
        out.messages = [
            SearchMessage(
                id=m.id, conversation_id=m.conversation_id, snippet=h["snippet"], occurred_at=m.occurred_at
            )
            for h in message_hits
            if (m := rows_m.get(h["id"])) is not None
        ]
    return out
