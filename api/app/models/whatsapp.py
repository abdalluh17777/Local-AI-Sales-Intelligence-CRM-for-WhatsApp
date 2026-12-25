"""WhatsApp accounts, conversations, messages and the blocklist (logic lives in ``app.wa``)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy import Boolean, Date, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import ActorMixin, Model


class WaAccount(ActorMixin, Model):
    __tablename__ = "wa_accounts"

    label: Mapped[str] = mapped_column(String(100))
    phone_e164: Mapped[str | None] = mapped_column(String(20), index=True)
    status: Mapped[str] = mapped_column(String(20), default="disconnected")
    last_connected_at: Mapped[datetime | None]
    daily_cap: Mapped[int | None] = mapped_column(Integer)
    warmup_started_on: Mapped[date | None] = mapped_column(Date)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)


class Conversation(ActorMixin, Model):
    __tablename__ = "conversations"

    wa_account_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("wa_accounts.id", ondelete="SET NULL"), index=True
    )
    contact_channel_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contact_channels.id", ondelete="SET NULL"), index=True
    )
    company_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("companies.id", ondelete="SET NULL"), index=True
    )
    contact_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contacts.id", ondelete="SET NULL"), index=True
    )
    wa_jid: Mapped[str] = mapped_column(String(100), index=True)
    state: Mapped[str] = mapped_column(String(20), default="new", index=True)
    awaiting_until: Mapped[datetime | None]
    last_inbound_at: Mapped[datetime | None]
    last_outbound_at: Mapped[datetime | None]
    unread_count: Mapped[int] = mapped_column(Integer, default=0)
    assigned_user_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    ai_summary: Mapped[str | None] = mapped_column(Text)
    ai_intent_latest: Mapped[str | None] = mapped_column(String(40))


class Message(Model):
    __tablename__ = "messages"

    conversation_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    direction: Mapped[str] = mapped_column(String(10))
    wa_message_id: Mapped[str | None] = mapped_column(String(128), index=True)
    body: Mapped[str | None] = mapped_column(Text)
    media_path: Mapped[str | None] = mapped_column(String(500))
    media_mime: Mapped[str | None] = mapped_column(String(100))
    status: Mapped[str] = mapped_column(String(20), default="queued", index=True)
    status_at: Mapped[datetime | None]
    error: Mapped[str | None] = mapped_column(Text)
    template_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("templates.id", ondelete="SET NULL"), index=True
    )
    template_variant_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("template_variants.id", ondelete="SET NULL"), index=True
    )
    campaign_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("campaigns.id", ondelete="SET NULL"), index=True
    )
    sequence_step_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("sequence_steps.id", ondelete="SET NULL"), index=True
    )
    rendered_from_json: Mapped[dict[str, Any] | None]
    raw_json: Mapped[dict[str, Any] | None]
    sent_by_user_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    occurred_at: Mapped[datetime] = mapped_column(index=True)

    __table_args__ = (Index("ix_messages_conversation_occurred", "conversation_id", "occurred_at"),)


class Blocklist(ActorMixin, Model):
    __tablename__ = "blocklist"

    value_e164: Mapped[str | None] = mapped_column(String(20), index=True)
    wa_jid: Mapped[str | None] = mapped_column(String(100), index=True)
    reason: Mapped[str | None] = mapped_column(Text)
    source: Mapped[str] = mapped_column(String(20), default="manual")
