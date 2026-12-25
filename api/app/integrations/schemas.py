"""Pydantic I/O of the integration endpoints (API tokens, outbound webhooks, website lead intake)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.schemas.crm import RequiredName

Scope = Literal["intake", "read", "write"]


# --------------------------------------------------------------------------------------------------------
# API tokens
# --------------------------------------------------------------------------------------------------------
SCOPES_HELP = (
    "intake (default) = only POST /api/intake/lead and GET /api/health; read = GET only; write = every "
    "method except the operator-only actions (needs confirm_write: true)"
)


class TokenCreateIn(BaseModel):
    name: RequiredName
    scopes: list[Scope] = Field(default_factory=lambda: ["intake"], description=SCOPES_HELP)
    expires_at: datetime | None = Field(default=None, description="null = never expires")
    confirm_write: bool = Field(
        default=False, description="must be true to create a token with the write scope (it can change data)"
    )


class TokenPatchIn(BaseModel):
    name: RequiredName | None = None
    scopes: list[Scope] | None = Field(default=None, description=SCOPES_HELP)
    expires_at: datetime | None = None
    is_active: bool | None = None
    confirm_write: bool = Field(default=False, description="must be true to give a token the write scope")


class TokenOut(BaseModel):
    id: str
    name: str
    prefix: str | None = Field(description="first characters of the token, to recognise it")
    scopes: list[str]
    is_active: bool
    expired: bool
    expires_at: datetime | None
    last_used_at: datetime | None
    created_at: datetime
    created_by: str | None
    created_by_name: str | None = None
    token: str | None = Field(
        default=None, description="the plain token: returned once, by POST /api/tokens, never again"
    )


# --------------------------------------------------------------------------------------------------------
# Outbound webhooks
# --------------------------------------------------------------------------------------------------------
class WebhookCreateIn(BaseModel):
    url: str = Field(min_length=8, max_length=500)
    events: list[str] = Field(
        min_length=1, max_length=20, description="see GET /api/webhooks/events; * = all"
    )
    is_active: bool = True
    secret: str | None = Field(default=None, min_length=16, max_length=100, description="default: generated")
    allow_private: bool = Field(
        default=False, description="allow a link-local / cloud-metadata address (refused otherwise)"
    )


class WebhookPatchIn(BaseModel):
    url: str | None = Field(default=None, min_length=8, max_length=500)
    events: list[str] | None = Field(default=None, min_length=1, max_length=20)
    is_active: bool | None = None
    rotate_secret: bool | None = Field(default=None, description="true = a new secret (returned once)")
    allow_private: bool | None = None


class WebhookOut(BaseModel):
    id: str
    url: str
    events: list[str]
    is_active: bool
    secret: str | None = Field(default=None, description="returned on create and after rotate_secret only")
    secret_hint: str
    last_status: str | None
    last_delivered_at: datetime | None
    failures: int
    pending: int = 0
    failed: int = 0
    is_local: bool = Field(
        default=False,
        description="the URL points at this machine or the local network (shown with a warning)",
    )
    allow_private: bool = False
    created_at: datetime
    created_by: str | None


class DeliveryOut(BaseModel):
    id: str
    webhook_id: str
    event: str
    status: str
    attempts: int
    next_attempt_at: datetime | None
    response_code: int | None
    last_error: str | None
    delivered_at: datetime | None
    created_at: datetime


class WebhookTestOut(BaseModel):
    delivered: bool
    response_code: int | None
    error: str | None
    delivery_id: str


class EventInfo(BaseModel):
    event: str
    label_ar: str


# --------------------------------------------------------------------------------------------------------
# Lead intake
# --------------------------------------------------------------------------------------------------------
class LeadIn(BaseModel):
    company_name: str = Field(min_length=1, max_length=300)
    contact_name: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=320)
    city: str | None = Field(default=None, max_length=100)
    source: str | None = Field(default=None, max_length=200, description="default «الموقع»")
    note: str | None = Field(default=None, max_length=4000)


class LeadOut(BaseModel):
    company_id: str
    company_name: str
    contact_id: str | None = Field(description="the contact created for the request (null when matched)")
    created_company: bool
    created_contact: bool
    matched_by: Literal["phone", "email", "name"] | None = Field(
        description="how an existing record was found (null = everything new); a match is never changed"
    )
    pending_review: bool = Field(
        default=False, description="true = the request waits on the matched company («طلب من الموقع» card)"
    )
    duplicate: bool = Field(
        default=False,
        description="true = the same submission arrived within 10 minutes (answer 200, nothing new)",
    )
    added_channels: list[str] = Field(
        default_factory=list, description="always empty: intake adds no channel"
    )
    task_id: str
    activity_id: str
    note_id: str | None = None
    tag_id: str | None = Field(default=None, description="the tag «موقع» (new records only)")


class IntakeMergeIn(BaseModel):
    entry_id: str | None = Field(default=None, description="the pending request (default: the newest)")
    contact_id: str | None = Field(
        default=None, description="add the channels to this contact of the company"
    )
    full_name: str | None = Field(
        default=None, max_length=200, description="else a new contact (default: the submitted name)"
    )


class IntakeDismissIn(BaseModel):
    entry_id: str | None = Field(default=None, description="the pending request (default: every one)")


class IntakeReviewOut(BaseModel):
    company_id: str
    entry_id: str | None
    contact_id: str | None
    created_contact: bool
    added_channels: list[str]
    skipped_channels: list[dict[str, Any]] = Field(description="channels that already belong to someone")
    pending: int = Field(description="website requests still waiting on the company")
