"""Users and authentication."""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import conflict
from app.core.security import DUMMY_HASH, SessionManager, hash_password, needs_rehash, verify_password
from app.core.time import now_utc
from app.models.enums import Role
from app.models.identity import User
from app.schemas.auth import UserCreateIn, UserOut, UserPatchIn
from app.services import audit
from app.services.common import get_or_404

USER_FIELDS = ("name", "email", "role", "is_active")


def to_out(user: User) -> UserOut:
    return UserOut.model_validate(user)


def user_count(session: Session) -> int:
    return int(session.scalar(select(func.count(User.id))) or 0)


def get_by_email(session: Session, email: str) -> User | None:
    return session.scalar(select(User).where(User.email == email.strip().lower()))


def create_user(session: Session, ctx: Ctx | None, data: UserCreateIn) -> User:
    if get_by_email(session, data.email):
        raise conflict("email_taken", "البريد الإلكتروني مستخدم لحساب آخر", {"email": data.email})
    user = User(
        name=data.name,
        email=data.email,
        password_hash=hash_password(data.password),
        role=data.role.value,
        is_active=True,
        created_by=ctx.user_id if ctx else None,
        updated_by=ctx.user_id if ctx else None,
    )
    session.add(user)
    session.flush()
    audit.record_ctx(session, ctx, "user.create", "user", user.id, None, audit.snapshot(user, USER_FIELDS))
    return user


def bootstrap_admin(session: Session, name: str, email: str, password: str, ip: str | None) -> User:
    if user_count(session) > 0:
        raise conflict("already_bootstrapped", "تم إنشاء حساب المشرف مسبقاً")
    user = create_user(
        session,
        Ctx(user_id=None, ip=ip),
        UserCreateIn(name=name, email=email, password=password, role=Role.admin),
    )
    user.created_by = user.id
    user.updated_by = user.id
    return user


def authenticate(session: Session, email: str, password: str) -> User | None:
    user = get_by_email(session, email)
    if user is None:
        verify_password(DUMMY_HASH, password)  # similar timing for unknown accounts
        return None
    if not verify_password(user.password_hash, password) or not user.is_active:
        return None
    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(password)
    return user


def login(
    session: Session, sessions: SessionManager, user: User, ip: str | None, user_agent: str | None
) -> str:
    user.last_login_at = now_utc()
    cookie = sessions.create(session, user, ip, user_agent)
    SessionManager.purge_expired(session)
    audit.record(
        session, actor_user_id=user.id, action="auth.login", entity_type="user", entity_id=user.id, ip=ip
    )
    return cookie


def active_admin_count(session: Session) -> int:
    return int(
        session.scalar(select(func.count(User.id)).where(User.role == "admin", User.is_active.is_(True))) or 0
    )


def update_user(
    session: Session, ctx: Ctx, user_id: str, data: UserPatchIn, current_session_id: str | None = None
) -> User:
    user = get_or_404(session, User, user_id, "المستخدم")
    before = audit.snapshot(user, USER_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    if changes.get("is_active") is False and user.id == ctx.user_id:
        raise conflict("cannot_deactivate_self", "لا يمكنك تعطيل حسابك")
    losing_admin = (
        user.role == "admin"
        and user.is_active
        and ((changes.get("role") not in (None, "admin")) or changes.get("is_active") is False)
    )
    if losing_admin and active_admin_count(session) <= 1:
        raise conflict("last_admin", "لا يمكن إزالة صلاحية آخر مشرف")
    if changes.get("name") is not None:
        user.name = changes["name"]
    if changes.get("role") is not None:
        user.role = Role(changes["role"]).value
    if changes.get("is_active") is not None:
        user.is_active = bool(changes["is_active"])
        if not user.is_active:
            SessionManager.revoke_user(session, user.id)
    if changes.get("password"):
        user.password_hash = hash_password(changes["password"])
        keep = current_session_id if user.id == ctx.user_id else None
        SessionManager.revoke_user(session, user.id, keep_session_id=keep)
    user.updated_by = ctx.user_id
    after = audit.snapshot(user, USER_FIELDS)
    if changes.get("password"):
        before["password"], after["password"] = "***", "*** (changed)"
    audit.record_change(session, ctx, "user.update", "user", user.id, before, after)
    return user


def list_users(session: Session) -> list[User]:
    return list(session.scalars(select(User).order_by(User.created_at, User.id)))
