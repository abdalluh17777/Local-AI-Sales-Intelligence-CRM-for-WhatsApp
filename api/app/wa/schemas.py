"""Pydantic I/O for the WhatsApp endpoints."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from app.schemas.crm import RequiredName


# --------------------------------------------------------------------------------------------------------
# Accounts
# --------------------------------------------------------------------------------------------------------
class AccountCreateIn(BaseModel):
    label: RequiredName
    daily_cap: int | None = Field(default=None, ge=1, le=10000)
    warmup_started_on: date | None = Field(default=None, description="defaults to today (warm-up starts now)")
    is_default: bool | None = None


class AccountPatchIn(BaseModel):
    label: RequiredName | None = None
    daily_cap: int | None = Field(default=None, ge=1, le=10000, description="null = warm-up/steady cap")
    warmup_started_on: date | None = None
    is_default: bool | None = None


class AccountOut(BaseModel):
    id: str
    label: str
    phone_e164: str | None
    status: str
    last_connected_at: datetime | None
    daily_cap: int | None
    warmup_started_on: date | None
    is_default: bool
    cap_today: int
    sends_today: int
    created_at: datetime
    updated_at: datetime
    warnings: list[str] = Field(default_factory=list)


class ConnectIn(BaseModel):
    method: Literal["qr", "pairing"] | None = None
    phone: str | None = Field(default=None, max_length=40)


class ConnectOut(BaseModel):
    status: str
    pairing_code: str | None = None


class PairIn(BaseModel):
    phone: str = Field(min_length=5, max_length=40)


class PairOut(BaseModel):
    code: str | None


class QrOut(BaseModel):
    qr: str | None = None
    expires_at: str | None = None
    pairing_code: str | None = None


class AccountStatusOut(BaseModel):
    account: AccountOut
    reachable: bool
    live: dict[str, Any] | None = None


# --------------------------------------------------------------------------------------------------------
# Verification
# --------------------------------------------------------------------------------------------------------
class CheckIn(BaseModel):
    channel_ids: list[str] = Field(min_length=1, max_length=2000)
    account_id: str | None = None


class CheckResultOut(BaseModel):
    channel_id: str
    contact_id: str | None = None
    phone: str | None = None
    exists: bool | None = None
    jid: str | None = None
    business_name: str | None = None
    error: str | None = None


class CheckOut(BaseModel):
    account_id: str | None
    results: list[CheckResultOut]
    checked: int
    exists: int
    not_exists: int
    errors: int


# --------------------------------------------------------------------------------------------------------
# Conversations and messages
# --------------------------------------------------------------------------------------------------------
class MessageOut(BaseModel):
    id: str
    conversation_id: str
    direction: str
    wa_message_id: str | None
    body: str | None
    media_path: str | None
    media_mime: str | None
    media_kind: str | None = None
    status: str
    status_at: datetime | None
    error: str | None
    template_id: str | None
    template_variant_id: str | None
    campaign_id: str | None
    sequence_step_id: str | None
    sent_by_user_id: str | None
    occurred_at: datetime
    quoted_wa_message_id: str | None = None
    unknown_delivery: bool = False
    reactions: list[dict[str, Any]] = Field(default_factory=list)
    push_name: str | None = None
    media_url: str | None = Field(default=None, description="GET it (signed in) to stream the file")
    transcript: str | None = Field(default=None, description="voice note text (Whisper), when transcribed")
    transcript_error: str | None = None


class LastMessage(BaseModel):
    id: str
    body: str | None
    direction: str
    status: str
    occurred_at: datetime


class ConversationItem(BaseModel):
    id: str
    wa_account_id: str | None
    wa_jid: str
    phone: str | None
    state: str
    company_id: str | None
    company_name: str | None = None
    contact_id: str | None
    contact_name: str | None = None
    contact_channel_id: str | None
    is_unknown: bool
    push_name: str | None = None
    unread_count: int
    last_inbound_at: datetime | None
    last_outbound_at: datetime | None
    last_activity_at: datetime | None
    awaiting_until: datetime | None
    assigned_user_id: str | None
    intent: str | None = Field(
        default=None, description="latest AI intent, or «suspected_opt_out» while the operator must decide"
    )
    needs_attention: bool = Field(
        default=False, description="a suspected opt-out waits for POST .../opt-out or .../release-hold"
    )
    ai_summary: str | None = None
    last_message: LastMessage | None = None
    created_at: datetime


class ConversationPage(BaseModel):
    items: list[ConversationItem]
    total: int
    page: int
    page_size: int


class HoldOut(BaseModel):
    suspected_opt_out: bool
    keyword: str | None = None
    rule: str | None = None
    message_id: str | None = None
    text: str | None = None
    held_sends: int = 0


class ConversationDetail(BaseModel):
    conversation: ConversationItem
    company: dict[str, Any] | None = None
    contact: dict[str, Any] | None = None
    channel: dict[str, Any] | None = None
    messages: list[MessageOut]
    has_more: bool
    next_before: str | None = None
    hold: HoldOut | None = None


class DeleteConversationOut(BaseModel):
    id: str
    deleted: bool
    messages: int


class OptOutConfirmIn(BaseModel):
    confirm: bool = Field(description="must be true")
    reason: str | None = Field(default=None, max_length=500)


class ReleaseHoldIn(BaseModel):
    resume: bool = Field(
        default=False,
        description="false: an ordinary reply (the stop rule cancels held sends); true: back to scheduled",
    )


class ReleaseHoldOut(BaseModel):
    conversation: ConversationItem
    released: int = 0
    cancelled: int = 0
    resumed_enrollments: int = 0
    stopped: int = 0


class SendIn(BaseModel):
    text: str | None = Field(default=None, max_length=4096)
    attachment_id: str | None = None
    quoted_wa_message_id: str | None = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def _something(self) -> SendIn:
        if not (self.text or "").strip() and not self.attachment_id:
            raise ValueError("text or attachment_id is required")
        return self


class SendOut(BaseModel):
    message: MessageOut
    warnings: list[str] = Field(default_factory=list)


class ReadOut(BaseModel):
    conversation_id: str
    unread_count: int
    warnings: list[str] = Field(default_factory=list)


class AssignIn(BaseModel):
    user_id: str | None = None


class AttachIn(BaseModel):
    company_id: str
    contact_id: str | None = None
    contact_name: str | None = Field(default=None, max_length=200)


class StateIn(BaseModel):
    state: Literal["new", "awaiting_reply", "replied", "engaged", "closed"]


class TodayInboxOut(BaseModel):
    replies_waiting: list[ConversationItem]
    awaiting_count: int
    scheduled_today: int
    sent_today: int
    reply_rate_7d: float | None


# --------------------------------------------------------------------------------------------------------
# Blocklist
# --------------------------------------------------------------------------------------------------------
class BlocklistIn(BaseModel):
    value: str = Field(
        min_length=3, max_length=100, description="phone number (any Saudi/international form) or JID"
    )
    reason: str | None = Field(default=None, max_length=1000)


class BlocklistOut(BaseModel):
    id: str
    value_e164: str | None
    wa_jid: str | None
    reason: str | None
    source: str
    created_by: str | None
    created_at: datetime


class BlocklistPage(BaseModel):
    items: list[BlocklistOut]
    total: int
    page: int
    page_size: int
