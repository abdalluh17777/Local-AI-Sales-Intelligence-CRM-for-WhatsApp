"""FastAPI dependencies shared by every router: DB session, current user, admin guard, request context."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Query, Request
from sqlalchemy.orm import Session

from app.core.errors import AppError, auth_required, forbidden
from app.core.principal import token_principal
from app.core.security import COOKIE_NAME, SessionManager
from app.db.session import get_db, read_session
from app.models.identity import User, UserSession

DB = Annotated[Session, Depends(get_db)]


def client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def session_manager(request: Request) -> SessionManager:
    return request.app.state.sessions


def current_session(request: Request, db: DB) -> tuple[User, UserSession]:
    """The signed-in user and session; for an API token (``Authorization: Bearer``) the token principal and
    ``None`` (see ``app.core.principal``)."""

    principal = token_principal(request)
    if principal is not None:
        return principal, None  # type: ignore[return-value]
    resolved = session_manager(request).resolve(db, request.cookies.get(COOKIE_NAME))
    if resolved is None:
        raise auth_required()
    user, sess = resolved
    request.state.user_id = user.id
    return user, sess


def current_user(pair: Annotated[tuple[User, UserSession], Depends(current_session)]) -> User:
    return pair[0]


def require_admin(user: Annotated[User, Depends(current_user)]) -> User:
    if user.role != "admin":
        raise forbidden("هذا الإجراء متاح للمشرف فقط")
    return user


CurrentUser = Annotated[User, Depends(current_user)]
AdminUser = Annotated[User, Depends(require_admin)]


@dataclass(frozen=True)
class Ctx:
    """Who is acting and from where; passed from routers to services for ``created_by`` and the audit log."""

    user_id: str | None
    ip: str | None
    role: str | None = None
    actor_label: str | None = None  # ``token:<name>`` when an API token acts (no user row)

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


def ctx_for(request: Request, user: User) -> Ctx:
    label = getattr(user, "label", None)  # API token principals (app.core.principal)
    return Ctx(user_id=user.id, ip=client_ip(request), role=user.role, actor_label=label)


def get_ctx(request: Request, user: CurrentUser) -> Ctx:
    return ctx_for(request, user)


def get_admin_ctx(request: Request, user: AdminUser) -> Ctx:
    return ctx_for(request, user)


RequestCtx = Annotated[Ctx, Depends(get_ctx)]
AdminCtx = Annotated[Ctx, Depends(get_admin_ctx)]


def get_unlocked_ctx(request: Request) -> Ctx:
    """Like ``RequestCtx`` but resolved with a read-only session, so the route does NOT hold the request-wide
    write lock: for async write routes that do slow work first (a backup) and then write in a short
    ``write_session()`` of their own."""

    principal = token_principal(request)
    if principal is not None:
        return ctx_for(request, principal)  # type: ignore[arg-type]
    with read_session() as db:
        resolved = session_manager(request).resolve(db, request.cookies.get(COOKIE_NAME))
    if resolved is None:
        raise auth_required()
    user = resolved[0]
    request.state.user_id = user.id
    return ctx_for(request, user)


UnlockedCtx = Annotated[Ctx, Depends(get_unlocked_ctx)]


@dataclass(frozen=True)
class PageParams:
    page: int
    page_size: int
    sort: str | None


def page_params(
    page: Annotated[int, Query(ge=1, description="1-based page number")] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
    sort: Annotated[str | None, Query(description="field or -field (descending)")] = None,
) -> PageParams:
    return PageParams(page=page, page_size=page_size, sort=sort)


Paging = Annotated[PageParams, Depends(page_params)]


def split_multi(values: list[str] | None) -> list[str]:
    """Accept both ``?x=a&x=b`` and ``?x=a,b``."""

    out: list[str] = []
    for v in values or []:
        out += [p.strip() for p in str(v).split(",") if p.strip()]
    return out


def ensure(condition: bool, code: str, message_ar: str, status: int = 409) -> None:
    if not condition:
        raise AppError(code, message_ar, status)
