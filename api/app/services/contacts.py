"""Contacts and contact channels: Saudi phone normalisation, duplicate detection, opt-out and blocklist."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import delete, exists, func, or_, select, update
from sqlalchemy.orm import Session, selectinload

from app.core.deps import Ctx, PageParams
from app.core.errors import AppError, conflict
from app.core.normalize import (
    classify_phone,
    is_valid_email,
    like_escape,
    normalize_email,
    normalize_person_name,
    normalize_phone,
    normalize_url,
    split_multi_phone,
)
from app.core.time import now_utc
from app.core.ws import hub
from app.db import fts
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.enums import ChannelKind
from app.models.timeline import Note
from app.models.whatsapp import Blocklist, Conversation
from app.schemas.crm import ChannelIn, ChannelPatchIn, ContactCreateIn, ContactOut, ContactPatchIn
from app.services import audit, custom_fields, tags
from app.services.common import apply_sort, paginate

CONTACT_FIELDS = (
    "company_id",
    "full_name",
    "role",
    "is_decision_maker",
    "preferred_language",
    "preferred_channel",
    "preferred_time",
    "consent_status",
    "opted_out_at",
    "notes",
    "source",
)
CHANNEL_FIELDS = ("kind", "value_raw", "value_e164", "is_primary", "source", "confidence")
PHONE_KINDS = {"mobile", "landline", "unified920"}

SORTS = {
    "id": Contact.id,
    "full_name": Contact.name_normalized,
    "created_at": Contact.created_at,
    "updated_at": Contact.updated_at,
    "consent_status": Contact.consent_status,
}


# --------------------------------------------------------------------------------------------------------
# Output
# --------------------------------------------------------------------------------------------------------
def contacts_out(session: Session, contacts: list[Contact]) -> list[ContactOut]:
    company_ids = {c.company_id for c in contacts if c.company_id}
    names = (
        dict(session.execute(select(Company.id, Company.name).where(Company.id.in_(company_ids))).all())
        if company_ids
        else {}
    )
    tag_map = tags.tags_for(session, "contact", [c.id for c in contacts])
    out = []
    for c in contacts:
        item = ContactOut.model_validate(c)
        item.company_name = names.get(c.company_id) if c.company_id else None
        item.tags = tag_map.get(c.id, [])
        out.append(item)
    return out


def to_out(session: Session, contact: Contact) -> ContactOut:
    return contacts_out(session, [contact])[0]


def load(session: Session, contact_id: str) -> Contact:
    contact = session.scalar(
        select(Contact).options(selectinload(Contact.channels)).where(Contact.id == contact_id)
    )
    if contact is None:
        raise AppError("not_found", "جهة الاتصال غير موجودة", 404, {"id": contact_id})
    return contact


# --------------------------------------------------------------------------------------------------------
# Channel parsing
# --------------------------------------------------------------------------------------------------------
@dataclass
class ParsedChannel:
    kind: str
    value_raw: str
    value_e164: str | None
    value_normalized: str


def _phone_kind(e164: str, requested: str | None) -> str:
    cls = classify_phone(e164)
    if cls in ("mobile", "unified920", "landline"):
        return cls  # the number's TYPE, deterministic; WhatsApp use is decided by a check (wa_eligibility)
    if cls == "tollfree":
        return "landline"
    return requested if requested in PHONE_KINDS else "mobile"


def parse_channel(value_raw: str, kind: ChannelKind | str | None = None) -> list[ParsedChannel]:
    """Normalise one input into one or more channels (a phone cell may hold several numbers)."""

    raw = " ".join(str(value_raw).split())
    requested = ChannelKind(kind).value if kind else None
    if requested == "email" or (requested is None and "@" in raw):
        email = normalize_email(raw)
        if not is_valid_email(email):
            raise AppError("invalid_email", "البريد الإلكتروني غير صالح", 422, {"value": raw})
        return [ParsedChannel("email", raw, None, email)]
    if requested == "linkedin" or (requested is None and "linkedin." in raw.lower()):
        url = normalize_url(raw)
        if not url:
            raise AppError("invalid_url", "الرابط غير صالح", 422, {"value": raw})
        return [ParsedChannel("linkedin", raw, None, url.rstrip("/").lower())]
    pieces = split_multi_phone(raw)
    if not pieces:
        raise AppError("invalid_phone", "رقم الهاتف غير صالح", 422, {"value": raw})
    parsed: list[ParsedChannel] = []
    seen: set[str] = set()
    for piece in pieces:
        e164 = normalize_phone(piece)
        if not e164:
            raise AppError("invalid_phone", "رقم الهاتف غير صالح", 422, {"value": piece})
        if e164 in seen:
            continue
        seen.add(e164)
        parsed.append(
            ParsedChannel(_phone_kind(e164, requested), piece if len(pieces) > 1 else raw, e164, e164)
        )
    return parsed


def find_duplicate(
    session: Session, value_normalized: str, exclude_id: str | None = None
) -> ContactChannel | None:
    stmt = select(ContactChannel).where(ContactChannel.value_normalized == value_normalized)
    if exclude_id:
        stmt = stmt.where(ContactChannel.id != exclude_id)
    return session.scalars(stmt.limit(1)).first()


def _raise_duplicate(dup: ContactChannel, value: str) -> None:
    raise conflict(
        "duplicate_channel",
        "وسيلة التواصل مسجلة مسبقاً لجهة اتصال أخرى",
        {"contact_id": dup.contact_id, "channel_id": dup.id, "value": value},
    )


def _check_new(session: Session, parsed: list[ParsedChannel]) -> None:
    for p in parsed:
        dup = find_duplicate(session, p.value_normalized)
        if dup is not None:
            _raise_duplicate(dup, p.value_normalized)


# --------------------------------------------------------------------------------------------------------
# Blocklist
# --------------------------------------------------------------------------------------------------------
def blocklist_add(
    session: Session,
    ctx: Ctx | None,
    value_e164: str | None,
    wa_jid: str | None,
    reason: str | None,
    source: str = "manual",
) -> Blocklist | None:
    if not value_e164 and not wa_jid:
        return None
    conds = []
    if value_e164:
        conds.append(Blocklist.value_e164 == value_e164)
    if wa_jid:
        conds.append(Blocklist.wa_jid == wa_jid)
    if session.scalar(select(Blocklist.id).where(or_(*conds)).limit(1)):
        return None
    row = Blocklist(
        value_e164=value_e164,
        wa_jid=wa_jid,
        reason=reason,
        source=source,
        created_by=ctx.user_id if ctx else None,
        updated_by=ctx.user_id if ctx else None,
    )
    session.add(row)
    return row


# --------------------------------------------------------------------------------------------------------
# Channels
# --------------------------------------------------------------------------------------------------------
def _ensure_primary(contact: Contact) -> None:
    if contact.channels and not any(ch.is_primary for ch in contact.channels):
        phones = [ch for ch in contact.channels if ch.kind == "mobile"] or contact.channels
        phones[0].is_primary = True


def _set_primary(contact: Contact, channel: ContactChannel) -> None:
    for ch in contact.channels:
        ch.is_primary = ch is channel


def _insert_parsed(
    session: Session,
    ctx: Ctx,
    contact: Contact,
    parsed: list[ParsedChannel],
    source: str | None,
    confidence: float | None,
    is_primary: bool | None,
) -> list[ContactChannel]:
    created = []
    for p in parsed:
        channel = ContactChannel(
            kind=p.kind,
            value_raw=p.value_raw,
            value_e164=p.value_e164,
            value_normalized=p.value_normalized,
            is_primary=False,
            source=source,
            confidence=confidence,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        contact.channels.append(channel)
        created.append(channel)
    session.flush()
    if is_primary and created:
        _set_primary(contact, created[0])
    _ensure_primary(contact)
    if contact.consent_status == "opted_out":
        for ch in created:
            if ch.value_e164:
                blocklist_add(session, ctx, ch.value_e164, None, "جهة اتصال ألغت الاشتراك", "manual")
    for ch in created:
        audit.record_ctx(
            session,
            ctx,
            "channel.create",
            "contact",
            contact.id,
            None,
            {"channel_id": ch.id, **audit.snapshot(ch, CHANNEL_FIELDS)},
        )
    return created


def add_channels(session: Session, ctx: Ctx, contact: Contact, data: ChannelIn) -> list[ContactChannel]:
    """Add one input (possibly several numbers) to ``contact``; 409 ``duplicate_channel`` if any exists."""

    parsed = parse_channel(data.value_raw, data.kind)
    _check_new(session, parsed)
    created = _insert_parsed(session, ctx, contact, parsed, data.source, data.confidence, data.is_primary)
    contact.updated_by = ctx.user_id
    fts.reindex_contact(session, contact)
    hub.publish_after_commit(session, "contact.updated", {"id": contact.id, "company_id": contact.company_id})
    return created


def update_channel(
    session: Session, ctx: Ctx, contact: Contact, channel_id: str, data: ChannelPatchIn
) -> ContactChannel:
    channel = next((ch for ch in contact.channels if ch.id == channel_id), None)
    if channel is None:
        raise AppError("not_found", "وسيلة التواصل غير موجودة", 404, {"id": channel_id})
    before = audit.snapshot(channel, CHANNEL_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    if changes.get("value_raw") is not None or changes.get("kind") is not None:
        parsed = parse_channel(
            changes.get("value_raw") or channel.value_raw, changes.get("kind") or channel.kind
        )
        if len(parsed) != 1:
            raise AppError("single_value_required", "أدخل رقماً واحداً فقط", 422)
        p = parsed[0]
        dup = find_duplicate(session, p.value_normalized, exclude_id=channel.id)
        if dup is not None:
            _raise_duplicate(dup, p.value_normalized)
        if p.value_normalized != channel.value_normalized:
            channel.wa_jid = None
            channel.wa_checked_at = None
            channel.wa_exists = None
            channel.wa_business_name = None
        channel.kind, channel.value_raw = p.kind, p.value_raw
        channel.value_e164, channel.value_normalized = p.value_e164, p.value_normalized
    if "source" in changes:
        channel.source = changes["source"]
    if "confidence" in changes:
        channel.confidence = changes["confidence"]
    if changes.get("is_primary") is True:
        _set_primary(contact, channel)
    elif changes.get("is_primary") is False:
        channel.is_primary = False
    channel.updated_by = ctx.user_id
    contact.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session,
        ctx,
        "channel.update",
        "contact",
        contact.id,
        {"channel_id": channel.id, **before},
        {"channel_id": channel.id, **audit.snapshot(channel, CHANNEL_FIELDS)},
    )
    fts.reindex_contact(session, contact)
    return channel


def delete_channel(session: Session, ctx: Ctx, contact: Contact, channel_id: str) -> None:
    channel = next((ch for ch in contact.channels if ch.id == channel_id), None)
    if channel is None:
        raise AppError("not_found", "وسيلة التواصل غير موجودة", 404, {"id": channel_id})
    audit.record_ctx(
        session,
        ctx,
        "channel.delete",
        "contact",
        contact.id,
        {"channel_id": channel.id, **audit.snapshot(channel, CHANNEL_FIELDS)},
        None,
    )
    contact.channels.remove(channel)
    session.flush()
    _ensure_primary(contact)
    contact.updated_by = ctx.user_id
    fts.reindex_contact(session, contact)


# --------------------------------------------------------------------------------------------------------
# Contacts
# --------------------------------------------------------------------------------------------------------
def _check_company(session: Session, company_id: str | None) -> None:
    if company_id and session.get(Company, company_id) is None:
        raise AppError("invalid_company", "الشركة غير موجودة", 422, {"company_id": company_id})


def create_contact(session: Session, ctx: Ctx, data: ContactCreateIn) -> Contact:
    _check_company(session, data.company_id)
    # Validate every channel first so nothing is written on a duplicate or invalid number.
    seen: set[str] = set()
    plan: list[tuple[ChannelIn, list[ParsedChannel]]] = []
    for ch_in in data.channels:
        fresh = [p for p in parse_channel(ch_in.value_raw, ch_in.kind) if p.value_normalized not in seen]
        _check_new(session, fresh)
        seen.update(p.value_normalized for p in fresh)
        if fresh:
            plan.append((ch_in, fresh))
    contact = Contact(
        company_id=data.company_id,
        full_name=data.full_name,
        name_normalized=normalize_person_name(data.full_name),
        role=data.role,
        is_decision_maker=data.is_decision_maker,
        preferred_language=data.preferred_language,
        preferred_channel=data.preferred_channel,
        preferred_time=data.preferred_time,
        consent_status=data.consent_status.value,
        notes=data.notes,
        source=(data.source or "manual").strip()[:100] or "manual",
        opted_out_at=now_utc() if data.consent_status.value == "opted_out" else None,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    contact.channels = []
    session.add(contact)
    session.flush()
    audit.record_ctx(
        session, ctx, "contact.create", "contact", contact.id, None, audit.snapshot(contact, CONTACT_FIELDS)
    )
    for ch_in, parsed in plan:
        _insert_parsed(session, ctx, contact, parsed, ch_in.source, ch_in.confidence, ch_in.is_primary)
    fts.reindex_contact(session, contact)
    hub.publish_after_commit(session, "contact.created", {"id": contact.id, "company_id": contact.company_id})
    from app.integrations.events import contact_payload, emit

    emit(session, "contact.created", contact_payload(session, contact))
    return contact


def update_contact(session: Session, ctx: Ctx, contact_id: str, data: ContactPatchIn) -> Contact:
    contact = load(session, contact_id)
    before = audit.snapshot(contact, CONTACT_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    if "company_id" in changes:
        _check_company(session, changes["company_id"])
        contact.company_id = changes["company_id"]
    if changes.get("full_name"):
        contact.full_name = changes["full_name"]
        contact.name_normalized = normalize_person_name(changes["full_name"])
    for key in ("role", "preferred_language", "preferred_channel", "preferred_time", "notes"):
        if key in changes:
            setattr(contact, key, changes[key])
    if changes.get("is_decision_maker") is not None:
        contact.is_decision_maker = changes["is_decision_maker"]
    if changes.get("consent_status") is not None:
        status = str(changes["consent_status"])
        if status == "opted_out" and contact.consent_status != "opted_out":
            _apply_opt_out(session, ctx, contact, None)
        contact.consent_status = status
        if status != "opted_out":
            contact.opted_out_at = None
    contact.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "contact.update", "contact", contact.id, before, audit.snapshot(contact, CONTACT_FIELDS)
    )
    fts.reindex_contact(session, contact)
    hub.publish_after_commit(session, "contact.updated", {"id": contact.id, "company_id": contact.company_id})
    return contact


def delete_contact(session: Session, ctx: Ctx, contact_id: str) -> None:
    contact = load(session, contact_id)
    conversations = session.scalar(
        select(func.count(Conversation.id)).where(Conversation.contact_id == contact.id)
    )
    if conversations:
        raise conflict(
            "has_conversations", "لا يمكن حذف جهة اتصال لها محادثات", {"conversations": conversations}
        )
    audit.record_ctx(
        session, ctx, "contact.delete", "contact", contact.id, audit.snapshot(contact, CONTACT_FIELDS), None
    )
    remove_dependents(session, [contact.id])
    session.delete(contact)
    hub.publish_after_commit(session, "contact.deleted", {"id": contact.id, "company_id": contact.company_id})


def remove_dependents(session: Session, contact_ids: list[str]) -> None:
    """Polymorphic rows (FTS, tags, custom values, notes) that the database cannot cascade."""

    for cid in contact_ids:
        fts.delete_contact(session, cid)
        tags.remove_entity(session, "contact", cid)
        custom_fields.remove_entity(session, "contact", cid)
    if contact_ids:
        session.execute(delete(Note).where(Note.entity_type == "contact", Note.entity_id.in_(contact_ids)))


def stop_pending_sends(
    session: Session, *, contact: Contact | None = None, e164: str | None = None, jid: str | None = None
) -> dict[str, int]:
    """Same effects as an opt-out received over WhatsApp: waiting campaign/sequence sends cancelled,
    recipients ``opted_out``, enrollments stopped (``app.campaigns``; nothing when that package is absent)."""

    try:
        from app.campaigns import effects
    except ImportError:  # pragma: no cover - the CRM core runs without the campaigns package
        return {}
    session.flush()
    return effects.stop_for_opt_out(session, contact=contact, e164=e164, jid=jid)


def _apply_opt_out(session: Session, ctx: Ctx, contact: Contact, reason: str | None) -> None:
    contact.consent_status = "opted_out"
    contact.opted_out_at = now_utc()
    for ch in contact.channels:
        if ch.value_e164 or ch.wa_jid:
            blocklist_add(session, ctx, ch.value_e164, ch.wa_jid, reason or "طلب إيقاف التواصل", "manual")
    session.execute(
        update(Conversation)
        .where(Conversation.contact_id == contact.id)
        .values(state="opted_out", awaiting_until=None, updated_at=now_utc())
    )
    session.execute(
        update(Conversation)
        .where(Conversation.contact_id == contact.id, Conversation.ai_intent_latest == "suspected_opt_out")
        .values(ai_intent_latest="opt_out")
    )
    stop_pending_sends(session, contact=contact)
    for ch in contact.channels:
        if ch.value_e164 or ch.wa_jid:
            stop_pending_sends(session, e164=ch.value_e164, jid=ch.wa_jid)


def opt_out(session: Session, ctx: Ctx, contact_id: str, reason: str | None) -> Contact:
    contact = load(session, contact_id)
    before = audit.snapshot(contact, CONTACT_FIELDS)
    _apply_opt_out(session, ctx, contact, reason)
    contact.updated_by = ctx.user_id
    session.flush()
    after = audit.snapshot(contact, CONTACT_FIELDS)
    after["reason"] = reason
    audit.record_change(session, ctx, "contact.opt_out", "contact", contact.id, before, after)
    hub.publish_after_commit(
        session, "contact.opted_out", {"id": contact.id, "company_id": contact.company_id}
    )
    return contact


def list_contacts(
    session: Session,
    paging: PageParams,
    *,
    q: str | None = None,
    company_id: str | None = None,
    is_decision_maker: bool | None = None,
    consent_status: list[str] | None = None,
    has_whatsapp: bool | None = None,
) -> tuple[list[ContactOut], int]:
    stmt = select(Contact).options(selectinload(Contact.channels))
    if q:
        ids = fts.match_ids(session, "contacts_fts", q, limit=5000)
        prefix = like_escape(normalize_person_name(q)) + "%"
        stmt = stmt.where(or_(Contact.id.in_(ids), Contact.name_normalized.like(prefix, escape="\\")))
    if company_id:
        stmt = stmt.where(Contact.company_id == company_id)
    if is_decision_maker is not None:
        stmt = stmt.where(Contact.is_decision_maker.is_(is_decision_maker))
    if consent_status:
        stmt = stmt.where(Contact.consent_status.in_(consent_status))
    if has_whatsapp is not None:
        wa = exists().where(ContactChannel.contact_id == Contact.id, ContactChannel.wa_exists.is_(True))
        stmt = stmt.where(wa if has_whatsapp else ~wa)
    stmt = apply_sort(stmt, paging.sort, SORTS, "-updated_at")
    rows, total = paginate(session, stmt, paging.page, paging.page_size)
    return contacts_out(session, rows), total


def get_contact(session: Session, contact_id: str) -> Contact:
    return load(session, contact_id)


def company_contacts(session: Session, company_id: str) -> list[Contact]:
    return list(
        session.scalars(
            select(Contact)
            .options(selectinload(Contact.channels))
            .where(Contact.company_id == company_id)
            .order_by(Contact.is_decision_maker.desc(), Contact.created_at)
        )
    )
