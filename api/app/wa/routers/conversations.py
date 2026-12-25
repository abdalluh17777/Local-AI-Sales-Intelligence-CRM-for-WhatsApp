"""Unified inbox (``/api/conversations``) and the Today inbox summary (``/api/today/inbox``)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Query

from app.core.deps import DB, AdminCtx, CurrentUser, Paging, RequestCtx, split_multi
from app.core.errors import AppError
from app.schemas.common import ERROR_RESPONSES
from app.wa import conversations, sending
from app.wa.db import WaCtx, run_read, run_write
from app.wa.gateway import GatewayError, get_client
from app.wa.schemas import (
    AssignIn,
    AttachIn,
    ConversationDetail,
    ConversationItem,
    ConversationPage,
    DeleteConversationOut,
    OptOutConfirmIn,
    ReadOut,
    ReleaseHoldIn,
    ReleaseHoldOut,
    SendIn,
    SendOut,
    StateIn,
    TodayInboxOut,
)

router = APIRouter(tags=["inbox"], responses=ERROR_RESPONSES)


def _page(
    db: Any,
    paging: Any,
    *,
    state: list[str] | None = None,
    account_id: str | None = None,
    assigned_user_id: str | None = None,
    unread: bool = False,
    intent: list[str] | None = None,
    company_id: str | None = None,
    contact_id: str | None = None,
    unknown: bool = False,
    q: str | None = None,
) -> dict[str, Any]:
    items, total = conversations.list_conversations(
        db,
        state=split_multi(state),
        account_id=account_id,
        assigned_user_id=assigned_user_id,
        unread=unread,
        intent=split_multi(intent),
        company_id=company_id,
        contact_id=contact_id,
        unknown=unknown,
        q=q,
        page=paging.page,
        page_size=paging.page_size,
    )
    return {"items": items, "total": total, "page": paging.page, "page_size": paging.page_size}


@router.get("/conversations", response_model=ConversationPage)
def list_conversations(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    state: Annotated[list[str] | None, Query()] = None,
    account_id: str | None = None,
    assigned_user_id: str | None = None,
    unread: bool = False,
    intent: Annotated[list[str] | None, Query()] = None,
    company_id: str | None = None,
    contact_id: str | None = None,
    unknown: bool = False,
    q: Annotated[str | None, Query(max_length=200)] = None,
) -> dict[str, Any]:
    """Sorted by last activity. ``unread=1``, ``unknown=1`` (no company/contact), ``q`` searches message text
    (FTS), company/contact names and phone digits; ``assigned_user_id=me`` is the current user."""

    if assigned_user_id == "me":
        assigned_user_id = user.id
    return _page(
        db,
        paging,
        state=state,
        account_id=account_id,
        assigned_user_id=assigned_user_id,
        unread=unread,
        intent=intent,
        company_id=company_id,
        contact_id=contact_id,
        unknown=unknown,
        q=q,
    )


@router.get("/conversations/unknown", response_model=ConversationPage)
def list_unknown(db: DB, user: CurrentUser, paging: Paging) -> dict[str, Any]:
    """The «رقم غير معروف» lane: conversations not linked to a company or contact."""

    return _page(db, paging, unknown=True)


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
def get_conversation(
    conversation_id: str,
    db: DB,
    user: CurrentUser,
    before: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict[str, Any]:
    """Messages oldest -> newest; pass ``before=<next_before>`` for the previous page."""

    return conversations.detail(db, conversation_id, before, limit)


@router.post("/conversations/{conversation_id}/messages", response_model=SendOut, status_code=201)
async def send_message(conversation_id: str, body: SendIn, ctx: WaCtx) -> dict[str, Any]:
    """Send now with a humanised typing delay. Opted-out/blocklisted: 409 ``opted_out``. Outside business
    hours
    the message is still sent and ``warnings`` contains «خارج ساعات العمل»."""

    return await sending.send_manual(conversation_id, body.model_dump(), ctx)


@router.post("/conversations/{conversation_id}/read", response_model=ReadOut)
async def mark_read(conversation_id: str, ctx: WaCtx) -> dict[str, Any]:
    targets = await run_read(conversations.read_targets, conversation_id)
    warnings: list[str] = []
    if targets["ids"] and targets["account_id"]:
        try:
            await get_client().read(targets["account_id"], targets["jid"], targets["ids"])
        except GatewayError as exc:
            warnings.append(exc.code)
    conv = await run_write(conversations.mark_read_local, ctx, conversation_id)
    return {"conversation_id": conv.id, "unread_count": conv.unread_count, "warnings": warnings}


@router.post("/conversations/{conversation_id}/assign", response_model=ConversationItem)
def assign(conversation_id: str, body: AssignIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    conv = conversations.assign(db, ctx, conversation_id, body.user_id)
    db.commit()
    return conversations.conversation_items(db, [conv])[0]


@router.post("/conversations/{conversation_id}/attach", response_model=ConversationItem)
def attach(conversation_id: str, body: AttachIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    """Link an unknown number to a company and contact (a contact is created from ``contact_name`` or the
    WhatsApp push name when ``contact_id`` is omitted); the number becomes a channel with its ``wa_jid``."""

    conv = conversations.attach(db, ctx, conversation_id, body.model_dump())
    db.commit()
    return conversations.conversation_items(db, [conv])[0]


@router.post("/conversations/{conversation_id}/state", response_model=ConversationItem)
def set_state(conversation_id: str, body: StateIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    conv = conversations.set_state(db, ctx, conversation_id, body.state)
    db.commit()
    return conversations.conversation_items(db, [conv])[0]


@router.post("/conversations/{conversation_id}/opt-out", response_model=ConversationItem)
def confirm_opt_out(conversation_id: str, body: OptOutConfirmIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    """Confirm an opt-out (``{confirm: true}``): blocklist with the matched keyword and the message, consent
    ``opted_out``, conversation ``opted_out``, waiting/held sends cancelled, enrollments stopped. 409
    ``opted_out`` when it already is."""

    if body.confirm is not True:
        raise AppError("confirm_required", "أكّد إلغاء الاشتراك بإرسال confirm: true", 422)
    conv = conversations.confirm_opt_out(db, ctx, conversation_id, body.reason)
    db.commit()
    return conversations.conversation_items(db, [conv])[0]


@router.post("/conversations/{conversation_id}/release-hold", response_model=ReleaseHoldOut)
def release_hold(
    conversation_id: str, db: DB, ctx: RequestCtx, body: ReleaseHoldIn | None = None
) -> dict[str, Any]:
    """Not an opt-out: clears ``needs_attention``. ``resume: false`` (default) treats the message as an
    ordinary reply (the SPEC stop rule cancels the held sends and stops the paused enrollments);
    ``resume: true`` puts them back to ``scheduled``/``active``. 409 ``no_hold`` when nothing is held."""

    conv, result = conversations.release_hold(db, ctx, conversation_id, resume=bool(body and body.resume))
    db.commit()
    return {"conversation": conversations.conversation_items(db, [conv])[0], **result}


@router.delete("/conversations/{conversation_id}", response_model=DeleteConversationOut)
def delete_conversation(
    conversation_id: str,
    db: DB,
    ctx: AdminCtx,
    force: Annotated[bool, Query(description="1 = also an open conversation")] = False,
) -> dict[str, Any]:
    """Admin: delete a ``closed`` / ``opted_out`` conversation (any state with ``force=1``) with its
    messages; campaign recipients keep their row (``message_id`` cleared). 409 ``conversation_active``."""

    result = conversations.delete_conversation(db, ctx, conversation_id, force=force)
    db.commit()
    return result


@router.get("/today/inbox", response_model=TodayInboxOut)
def today_inbox(db: DB, user: CurrentUser) -> dict[str, Any]:
    return conversations.today_inbox(db)
