"""Auth, users and shifts."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Any

from pydantic import AfterValidator, BaseModel, Field, field_validator

from app.core.security import PASSWORD_MIN_LENGTH
from app.models.enums import Role
from app.schemas.common import ORMModel

_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def _email(value: str) -> str:
    value = (value or "").strip().lower()
    if not _EMAIL_RE.fullmatch(value) or len(value) > 320:
        raise ValueError("بريد إلكتروني غير صالح")
    return value


def _password(value: str) -> str:
    if len(value) < PASSWORD_MIN_LENGTH:
        raise ValueError(f"كلمة المرور يجب ألا تقل عن {PASSWORD_MIN_LENGTH} أحرف")
    if len(value) > 256:
        raise ValueError("كلمة المرور طويلة جداً")
    return value


def _name(value: str) -> str:
    value = " ".join((value or "").split())
    if not value:
        raise ValueError("الاسم مطلوب")
    return value


EmailField = Annotated[str, AfterValidator(_email)]
PasswordField = Annotated[str, AfterValidator(_password)]
NameField = Annotated[str, Field(max_length=200), AfterValidator(_name)]


class UserOut(ORMModel):
    id: str
    name: str
    email: str
    role: Role
    is_active: bool
    last_login_at: datetime | None
    created_at: datetime


class UserBriefOut(BaseModel):
    """An active user for pickers (``GET /api/users?all=1``, any role)."""

    id: str
    name: str


class AuthStatusOut(BaseModel):
    needs_bootstrap: bool


class BootstrapIn(BaseModel):
    name: NameField
    email: EmailField
    password: PasswordField


class LoginIn(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=256)

    @field_validator("email")
    @classmethod
    def _lower(cls, v: str) -> str:
        return v.strip().lower()


class UserEnvelope(BaseModel):
    user: UserOut


class ShiftOut(BaseModel):
    id: str
    user_id: str
    user_name: str
    started_at: datetime
    ended_at: datetime | None
    handover_note: str | None
    ai_summary_json: dict[str, Any] | None


class MeOut(BaseModel):
    user: UserOut
    active_shift: ShiftOut | None


class UserCreateIn(BaseModel):
    name: NameField
    email: EmailField
    password: PasswordField
    role: Role = Role.operator


class UserPatchIn(BaseModel):
    name: NameField | None = None
    role: Role | None = None
    is_active: bool | None = None
    password: PasswordField | None = None


class CurrentShiftOut(BaseModel):
    shift: ShiftOut | None


class ShiftEndIn(BaseModel):
    handover_note: str | None = Field(default=None, max_length=10000)
