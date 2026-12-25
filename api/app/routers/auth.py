"""Authentication: bootstrap, login, logout, me."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response
from fastapi.responses import Response as RawResponse

from app.core.deps import DB, CurrentUser, client_ip, session_manager
from app.core.errors import AppError
from app.core.security import COOKIE_NAME
from app.schemas.auth import AuthStatusOut, BootstrapIn, LoginIn, MeOut, UserEnvelope
from app.schemas.common import ERROR_RESPONSES
from app.services import audit, shifts, users

router = APIRouter(prefix="/auth", tags=["auth"], responses=ERROR_RESPONSES)


def _set_cookie(request: Request, response: Response, value: str) -> None:
    response.set_cookie(
        COOKIE_NAME,
        value,
        max_age=session_manager(request).max_age,
        httponly=True,
        samesite="strict",
        secure=False,
        path="/",
    )


@router.get("/status", response_model=AuthStatusOut)
def auth_status(db: DB) -> AuthStatusOut:
    return AuthStatusOut(needs_bootstrap=users.user_count(db) == 0)


@router.post("/bootstrap", response_model=UserEnvelope, status_code=201)
def bootstrap(body: BootstrapIn, request: Request, response: Response, db: DB) -> UserEnvelope:
    ip = client_ip(request)
    user = users.bootstrap_admin(db, body.name, body.email, body.password, ip)
    cookie = users.login(db, session_manager(request), user, ip, request.headers.get("user-agent"))
    db.commit()
    _set_cookie(request, response, cookie)
    request.state.user_id = user.id
    return UserEnvelope(user=users.to_out(user))


@router.post("/login", response_model=UserEnvelope)
def login(body: LoginIn, request: Request, response: Response, db: DB) -> UserEnvelope:
    ip = client_ip(request) or "unknown"
    throttle = request.app.state.login_throttle
    retry = throttle.retry_after(ip, body.email)
    if retry is not None:
        minutes = max(1, -(-retry // 60))
        raise AppError(
            "too_many_attempts",
            f"محاولات دخول كثيرة، حاول مرة أخرى بعد {minutes} دقيقة",
            429,
            {"retry_after_seconds": retry},
            headers={"Retry-After": str(retry)},
        )
    user = users.authenticate(db, body.email, body.password)
    if user is None:
        throttle.fail(ip, body.email)
        audit.record(
            db,
            actor_user_id=None,
            action="auth.login_failed",
            entity_type="user",
            entity_id=None,
            after={"email": body.email},
            ip=ip,
        )
        db.commit()
        raise AppError("invalid_credentials", "البريد الإلكتروني أو كلمة المرور غير صحيحة", 401)
    throttle.success(ip, body.email)
    cookie = users.login(db, session_manager(request), user, ip, request.headers.get("user-agent"))
    db.commit()
    _set_cookie(request, response, cookie)
    request.state.user_id = user.id
    return UserEnvelope(user=users.to_out(user))


@router.post("/logout", status_code=204, response_class=RawResponse)
def logout(request: Request, db: DB) -> RawResponse:
    manager = session_manager(request)
    cookie = request.cookies.get(COOKIE_NAME)
    resolved = manager.resolve(db, cookie)
    manager.revoke(db, cookie)
    if resolved is not None:
        request.state.user_id = resolved[0].id
        audit.record(
            db,
            actor_user_id=resolved[0].id,
            action="auth.logout",
            entity_type="user",
            entity_id=resolved[0].id,
            ip=client_ip(request),
        )
    db.commit()
    response = RawResponse(status_code=204)
    response.delete_cookie(COOKIE_NAME, path="/", httponly=True, samesite="strict")
    return response


@router.get("/me", response_model=MeOut)
def me(user: CurrentUser, db: DB) -> MeOut:
    shift = shifts.open_shift_for(db, user.id)
    return MeOut(user=users.to_out(user), active_shift=shifts.to_out(shift) if shift else None)
