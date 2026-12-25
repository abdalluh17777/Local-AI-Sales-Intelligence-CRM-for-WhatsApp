"""Blocklist (``/api/blocklist``): numbers that are never messaged (opt-outs, manual blocks, bounces)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Query
from fastapi.responses import Response
from sqlalchemy import func, or_, select

from app.campaigns import effects
from app.core.deps import DB, AdminCtx, CurrentUser, Paging, RequestCtx
from app.core.errors import AppError, conflict, not_found
from app.core.normalize import normalize_phone
from app.models.whatsapp import Blocklist
from app.schemas.common import ERROR_RESPONSES
from app.services import audit
from app.services.contacts import blocklist_add
from app.wa.schemas import BlocklistIn, BlocklistOut, BlocklistPage
from app.wa.service import e164_from_jid, jid_from_e164, normalize_jid

router = APIRouter(prefix="/blocklist", tags=["whatsapp"], responses=ERROR_RESPONSES)


def _out(row: Blocklist) -> dict[str, Any]:
    return {
        "id": row.id,
        "value_e164": row.value_e164,
        "wa_jid": row.wa_jid,
        "reason": row.reason,
        "source": row.source,
        "created_by": row.created_by,
        "created_at": row.created_at,
    }


@router.get("", response_model=BlocklistPage)
def list_blocklist(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    q: Annotated[str | None, Query(max_length=100)] = None,
    source: str | None = None,
) -> dict[str, Any]:
    stmt = select(Blocklist)
    if q:
        digits = "".join(ch for ch in q if ch.isdigit()).lstrip("0")
        term = f"%{digits or q.strip()}%"
        stmt = stmt.where(
            or_(Blocklist.value_e164.like(term), Blocklist.wa_jid.like(term), Blocklist.reason.like(term))
        )
    if source:
        stmt = stmt.where(Blocklist.source == source)
    total = int(db.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = db.scalars(
        stmt.order_by(Blocklist.created_at.desc(), Blocklist.id)
        .limit(paging.page_size)
        .offset((paging.page - 1) * paging.page_size)
    )
    return {
        "items": [_out(r) for r in rows],
        "total": total,
        "page": paging.page,
        "page_size": paging.page_size,
    }


@router.post("", response_model=BlocklistOut, status_code=201)
def add_blocklist(body: BlocklistIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    value = body.value.strip()
    if "@" in value:
        jid = normalize_jid(value)
        e164 = e164_from_jid(jid)
    else:
        e164 = normalize_phone(value)
        if not e164:
            raise AppError("invalid_phone", "رقم الهاتف غير صالح", 422, {"value": value})
        jid = jid_from_e164(e164)
    row = blocklist_add(db, ctx, e164, jid, body.reason, "manual")
    if row is None:
        raise conflict("already_blocked", "الرقم موجود في قائمة المنع", {"value_e164": e164, "wa_jid": jid})
    db.flush()
    # same effects as an opt-out over WhatsApp: nothing waits to be sent to this number any more
    stopped = effects.stop_for_opt_out(db, e164=e164, jid=jid)
    audit.record_ctx(
        db, ctx, "blocklist.add", "blocklist", row.id, None, {"value_e164": e164, "wa_jid": jid, **stopped}
    )
    db.commit()
    return _out(row)


@router.delete("/{entry_id}", status_code=204, response_class=Response)
def delete_blocklist(entry_id: str, db: DB, ctx: AdminCtx) -> Response:
    """Admin only. Opt-outs are permanent by policy; remove only an entry added by mistake."""

    row = db.get(Blocklist, entry_id)
    if row is None:
        raise not_found("العنصر", {"id": entry_id})
    audit.record_ctx(db, ctx, "blocklist.delete", "blocklist", row.id, _out(row), None)
    db.delete(row)
    db.commit()
    return Response(status_code=204)
