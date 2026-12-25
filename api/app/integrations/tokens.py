"""API tokens: admin CRUD. The plain token is returned once (on create); only its SHA-256 is stored."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.principal import hash_token, new_token, normalize_scopes, reset_touch_cache
from app.core.time import ensure_utc, now_utc
from app.models.identity import User
from app.models.integrations import ApiToken
from app.services import audit

TOKEN_FIELDS = ("name", "scopes_json", "expires_at", "is_active")


def token_dict(session: Session, row: ApiToken, plain: str | None = None) -> dict[str, Any]:
    creator = session.get(User, row.created_by) if row.created_by else None
    expired = row.expires_at is not None and ensure_utc(row.expires_at) <= now_utc()
    return {
        "id": row.id,
        "name": row.name,
        "prefix": row.token_prefix,
        "scopes": list(normalize_scopes(row.scopes_json)),
        "is_active": row.is_active,
        "expired": expired,
        "expires_at": row.expires_at,
        "last_used_at": row.last_used_at,
        "created_at": row.created_at,
        "created_by": row.created_by,
        "created_by_name": creator.name if creator else None,
        "token": plain,
    }


def get_token(session: Session, token_id: str) -> ApiToken:
    row = session.get(ApiToken, token_id)
    if row is None:
        raise AppError("not_found", "المفتاح غير موجود", 404, {"id": token_id})
    return row


def list_tokens(session: Session) -> list[ApiToken]:
    return list(session.scalars(select(ApiToken).order_by(ApiToken.created_at.desc(), ApiToken.id)))


def _require_write_confirmation(scopes: Any, confirm_write: bool) -> None:
    """A ``write`` token can change data through the whole API: the admin confirms it."""

    if "write" in normalize_scopes(scopes) and not confirm_write:
        raise AppError(
            "confirm_write_required",
            "مفتاح الكتابة يستطيع تعديل البيانات؛ أكّد ذلك (confirm_write) أو اختر مفتاح استقبال الطلبات",
            422,
        )


def create_token(
    session: Session,
    ctx: Ctx,
    name: str,
    scopes: list[str],
    expires_at: datetime | None,
    confirm_write: bool = False,
) -> tuple[ApiToken, str]:
    if expires_at is not None and ensure_utc(expires_at) <= now_utc():
        raise AppError("invalid_expiry", "تاريخ الانتهاء يجب أن يكون في المستقبل", 422)
    _require_write_confirmation(scopes, confirm_write)
    plain = new_token()
    row = ApiToken(
        name=name.strip()[:100],
        token_hash=hash_token(plain),
        token_prefix=plain[:10],
        scopes_json=list(normalize_scopes(scopes)),
        created_by=ctx.user_id,
        expires_at=ensure_utc(expires_at) if expires_at else None,
        is_active=True,
    )
    session.add(row)
    session.flush()
    audit.record_ctx(
        session, ctx, "api_token.create", "api_token", row.id, None, audit.snapshot(row, TOKEN_FIELDS)
    )
    return row, plain


def update_token(session: Session, ctx: Ctx, token_id: str, data: dict[str, Any]) -> ApiToken:
    row = get_token(session, token_id)
    before = audit.snapshot(row, TOKEN_FIELDS)
    if data.get("name"):
        row.name = str(data["name"]).strip()[:100]
    if data.get("scopes") is not None:
        if "write" not in normalize_scopes(row.scopes_json):
            _require_write_confirmation(data["scopes"], bool(data.get("confirm_write")))
        row.scopes_json = list(normalize_scopes(data["scopes"]))
    if "expires_at" in data:
        row.expires_at = ensure_utc(data["expires_at"]) if data["expires_at"] else None
    if data.get("is_active") is not None:
        row.is_active = bool(data["is_active"])
    session.flush()
    reset_touch_cache()
    audit.record_change(
        session, ctx, "api_token.update", "api_token", row.id, before, audit.snapshot(row, TOKEN_FIELDS)
    )
    return row


def delete_token(session: Session, ctx: Ctx, token_id: str) -> None:
    row = get_token(session, token_id)
    audit.record_ctx(
        session, ctx, "api_token.delete", "api_token", row.id, audit.snapshot(row, TOKEN_FIELDS), None
    )
    session.delete(row)
    session.flush()
    reset_touch_cache()
