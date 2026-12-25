"""WhatsApp accounts (``/api/wa/accounts``): CRM rows plus connect / QR / pairing / logout via the gateway.

Routes that call the gateway are async and never hold the database write lock while waiting on it.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from fastapi.responses import Response

from app.core.deps import DB, AdminCtx, CurrentUser
from app.schemas.common import ERROR_RESPONSES
from app.wa import accounts
from app.wa.db import WaAdminCtx, WaCtx, WaUser, run_read
from app.wa.schemas import (
    AccountCreateIn,
    AccountOut,
    AccountPatchIn,
    AccountStatusOut,
    ConnectIn,
    ConnectOut,
    PairIn,
    PairOut,
    QrOut,
)

router = APIRouter(prefix="/wa/accounts", tags=["whatsapp"], responses=ERROR_RESPONSES)


@router.get("", response_model=list[AccountOut])
def list_accounts(db: DB, user: CurrentUser) -> list[dict[str, Any]]:
    return accounts.list_accounts(db)


@router.post("", response_model=AccountOut, status_code=201)
async def create_account(body: AccountCreateIn, ctx: WaAdminCtx) -> dict[str, Any]:
    """Creates the CRM row and the gateway account with the same id (``warnings`` when the gateway is
    down)."""

    return await accounts.create_account(body.model_dump(), ctx)


@router.patch("/{account_id}", response_model=AccountOut)
def update_account(account_id: str, body: AccountPatchIn, db: DB, ctx: AdminCtx) -> dict[str, Any]:
    a = accounts.update_account(db, ctx, account_id, body.model_dump(exclude_unset=True))
    db.commit()
    return accounts.account_dict(db, a)


@router.delete("/{account_id}", status_code=204, response_class=Response)
async def delete_account(account_id: str, ctx: WaAdminCtx) -> Response:
    """Admin only; the account must be disconnected and have no conversations."""

    await accounts.delete(account_id, ctx)
    return Response(status_code=204)


@router.post("/{account_id}/connect", response_model=ConnectOut)
async def connect(account_id: str, ctx: WaCtx, body: ConnectIn | None = None) -> dict[str, Any]:
    body = body or ConnectIn()
    return await accounts.connect(account_id, body.method, body.phone)


@router.get("/{account_id}/qr", response_model=QrOut)
async def qr(account_id: str, user: WaUser) -> dict[str, Any]:
    return await accounts.qr(account_id)


@router.post("/{account_id}/pair", response_model=PairOut)
async def pair(account_id: str, body: PairIn, ctx: WaCtx) -> dict[str, Any]:
    return await accounts.pair(account_id, body.phone)


@router.post("/{account_id}/logout", response_model=AccountOut)
async def logout(account_id: str, ctx: WaAdminCtx) -> dict[str, Any]:
    """Admin only. Logs out from WhatsApp (removes the linked device) and wipes the gateway session."""

    return await accounts.logout(account_id, ctx)


@router.post("/{account_id}/disconnect", response_model=AccountOut)
async def disconnect(account_id: str, ctx: WaAdminCtx) -> dict[str, Any]:
    """Admin only. Closes the socket and keeps the session (reconnect without a new QR)."""

    return await accounts.disconnect(account_id, ctx)


@router.get("/{account_id}/status", response_model=AccountStatusOut)
async def status(account_id: str, user: WaUser) -> dict[str, Any]:
    """CRM row merged with the gateway's live status (the row is corrected when they differ)."""

    return await accounts.status(account_id)


@router.get("/{account_id}", response_model=AccountOut)
async def get_account(account_id: str, user: WaUser) -> dict[str, Any]:
    return await run_read(accounts._out, account_id)
