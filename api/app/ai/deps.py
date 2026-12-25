"""Dependencies for AI routes that wait on the model.

The standard ``DB`` dependency holds the process write lock for the whole of a POST request. A model
call takes seconds, so AI routes resolve the user with a lock-free session instead and the job runner
writes its rows in a short transaction of its own (``persist="now"``).
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.core.errors import auth_required, forbidden
from app.core.principal import token_principal
from app.core.security import COOKIE_NAME
from app.db.session import SessionLocal
from app.models.identity import User


def ai_db() -> Iterator[Session]:
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


AiDB = Annotated[Session, Depends(ai_db)]


def ai_user(request: Request, db: AiDB) -> User:
    principal = token_principal(request)
    if principal is not None:
        return principal  # type: ignore[return-value]
    resolved = request.app.state.sessions.resolve(db, request.cookies.get(COOKIE_NAME))
    if resolved is None:
        raise auth_required()
    user, _ = resolved
    request.state.user_id = user.id
    return user


AiUser = Annotated[User, Depends(ai_user)]


def ai_admin(user: AiUser) -> User:
    if user.role != "admin":
        raise forbidden("هذا الإجراء متاح للمشرف فقط")
    return user


AiAdmin = Annotated[User, Depends(ai_admin)]
