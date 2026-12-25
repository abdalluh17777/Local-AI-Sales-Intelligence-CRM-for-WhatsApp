"""API tokens (``/api/tokens``, admin only): the plain token is returned once, by the create call."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import Response

from app.core.deps import DB, AdminCtx
from app.integrations import tokens
from app.integrations.schemas import TokenCreateIn, TokenOut, TokenPatchIn
from app.schemas.common import ERROR_RESPONSES

router = APIRouter(prefix="/tokens", tags=["integrations"], responses=ERROR_RESPONSES)


@router.get("", response_model=list[TokenOut])
def list_tokens(db: DB, ctx: AdminCtx) -> list[dict]:
    return [tokens.token_dict(db, t) for t in tokens.list_tokens(db)]


@router.post("", response_model=TokenOut, status_code=201)
def create_token(body: TokenCreateIn, db: DB, ctx: AdminCtx) -> dict:
    """``token`` in the answer is the only time the plain value is shown: use it as
    ``Authorization: Bearer <token>``. Default scope ``intake`` (the website form only); ``write`` needs
    ``confirm_write: true`` (422 ``confirm_write_required``)."""

    row, plain = tokens.create_token(
        db, ctx, body.name, list(body.scopes), body.expires_at, body.confirm_write
    )
    db.commit()
    return tokens.token_dict(db, row, plain)


@router.patch("/{token_id}", response_model=TokenOut)
def update_token(token_id: str, body: TokenPatchIn, db: DB, ctx: AdminCtx) -> dict:
    row = tokens.update_token(db, ctx, token_id, body.model_dump(exclude_unset=True))
    db.commit()
    return tokens.token_dict(db, row)


@router.delete("/{token_id}", status_code=204, response_class=Response)
def delete_token(token_id: str, db: DB, ctx: AdminCtx) -> Response:
    tokens.delete_token(db, ctx, token_id)
    db.commit()
    return Response(status_code=204)
