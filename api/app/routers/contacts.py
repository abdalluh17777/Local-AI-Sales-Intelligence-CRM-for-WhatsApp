"""Contacts and their channels. (WhatsApp verification of a channel belongs to app.wa.)"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query
from fastapi.responses import Response

from app.core.deps import DB, CurrentUser, Paging, RequestCtx, split_multi
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.crm import (
    ChannelIn,
    ChannelOut,
    ChannelPatchIn,
    ContactCreateIn,
    ContactOut,
    ContactPatchIn,
    OptOutIn,
)
from app.services import contacts

router = APIRouter(prefix="/contacts", tags=["contacts"], responses=ERROR_RESPONSES)


@router.get("", response_model=Page[ContactOut])
def list_contacts(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    q: Annotated[str | None, Query(max_length=200)] = None,
    company_id: str | None = None,
    is_decision_maker: bool | None = None,
    consent_status: Annotated[list[str] | None, Query()] = None,
    has_whatsapp: bool | None = None,
) -> Page[ContactOut]:
    items, total = contacts.list_contacts(
        db,
        paging,
        q=q,
        company_id=company_id,
        is_decision_maker=is_decision_maker,
        consent_status=split_multi(consent_status),
        has_whatsapp=has_whatsapp,
    )
    return Page[ContactOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.post("", response_model=ContactOut, status_code=201)
def create_contact(body: ContactCreateIn, db: DB, ctx: RequestCtx) -> ContactOut:
    contact = contacts.create_contact(db, ctx, body)
    db.commit()
    return contacts.to_out(db, contact)


@router.get("/{contact_id}", response_model=ContactOut)
def get_contact(contact_id: str, db: DB, user: CurrentUser) -> ContactOut:
    return contacts.to_out(db, contacts.get_contact(db, contact_id))


@router.patch("/{contact_id}", response_model=ContactOut)
def update_contact(contact_id: str, body: ContactPatchIn, db: DB, ctx: RequestCtx) -> ContactOut:
    contact = contacts.update_contact(db, ctx, contact_id, body)
    db.commit()
    return contacts.to_out(db, contact)


@router.delete("/{contact_id}", status_code=204, response_class=Response)
def delete_contact(contact_id: str, db: DB, ctx: RequestCtx) -> Response:
    contacts.delete_contact(db, ctx, contact_id)
    db.commit()
    return Response(status_code=204)


@router.post("/{contact_id}/channels", response_model=ContactOut, status_code=201)
def add_channel(contact_id: str, body: ChannelIn, db: DB, ctx: RequestCtx) -> ContactOut:
    """Normalise and add a channel; one input may hold several numbers. Returns the updated contact."""

    contact = contacts.get_contact(db, contact_id)
    contacts.add_channels(db, ctx, contact, body)
    db.commit()
    return contacts.to_out(db, contact)


@router.patch("/{contact_id}/channels/{channel_id}", response_model=ChannelOut)
def update_channel(
    contact_id: str, channel_id: str, body: ChannelPatchIn, db: DB, ctx: RequestCtx
) -> ChannelOut:
    contact = contacts.get_contact(db, contact_id)
    channel = contacts.update_channel(db, ctx, contact, channel_id, body)
    db.commit()
    return ChannelOut.model_validate(channel)


@router.delete("/{contact_id}/channels/{channel_id}", status_code=204, response_class=Response)
def delete_channel(contact_id: str, channel_id: str, db: DB, ctx: RequestCtx) -> Response:
    contact = contacts.get_contact(db, contact_id)
    contacts.delete_channel(db, ctx, contact, channel_id)
    db.commit()
    return Response(status_code=204)


@router.post("/{contact_id}/opt-out", response_model=ContactOut)
def opt_out(contact_id: str, body: OptOutIn, db: DB, ctx: RequestCtx) -> ContactOut:
    contact = contacts.opt_out(db, ctx, contact_id, body.reason)
    db.commit()
    return contacts.to_out(db, contact)
