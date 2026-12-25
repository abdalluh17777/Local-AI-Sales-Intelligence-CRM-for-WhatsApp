"""User administration (admin only)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query

from app.core.deps import DB, AdminCtx, CurrentUser, current_session
from app.core.errors import forbidden
from app.models.identity import User, UserSession
from app.schemas.auth import UserBriefOut, UserCreateIn, UserOut, UserPatchIn
from app.schemas.common import ERROR_RESPONSES
from app.services import users

router = APIRouter(prefix="/users", tags=["users"], responses=ERROR_RESPONSES)


@router.get("", response_model=list[UserOut] | list[UserBriefOut])
def list_users(
    db: DB,
    user: CurrentUser,
    all: Annotated[
        bool, Query(description="1 = `{id, name}` of every active user, for any role (assignee pickers)")
    ] = False,
) -> list[UserOut] | list[UserBriefOut]:
    """Admin: every account. ``?all=1`` (any signed-in user): active users as ``{id, name}`` only."""

    if all:
        return [UserBriefOut(id=u.id, name=u.name) for u in users.list_users(db) if u.is_active]
    if user.role != "admin":
        raise forbidden("هذا الإجراء متاح للمشرف فقط")
    return [users.to_out(u) for u in users.list_users(db)]


@router.post("", response_model=UserOut, status_code=201)
def create_user(body: UserCreateIn, db: DB, ctx: AdminCtx) -> UserOut:
    user = users.create_user(db, ctx, body)
    db.commit()
    return users.to_out(user)


@router.patch("/{user_id}", response_model=UserOut)
def update_user(
    user_id: str,
    body: UserPatchIn,
    db: DB,
    ctx: AdminCtx,
    pair: Annotated[tuple[User, UserSession], Depends(current_session)],
) -> UserOut:
    user = users.update_user(db, ctx, user_id, body, current_session_id=pair[1].id if pair[1] else None)
    db.commit()
    return users.to_out(user)
