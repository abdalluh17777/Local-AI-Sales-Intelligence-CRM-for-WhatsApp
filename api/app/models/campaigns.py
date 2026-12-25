"""Templates, campaigns, scheduling and sequences (logic lives in ``app.campaigns``)."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, Float, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import ActorMixin, Model


class Template(ActorMixin, Model):
    __tablename__ = "templates"

    name: Mapped[str] = mapped_column(String(200))
    channel: Mapped[str] = mapped_column(String(20), default="whatsapp")
    purpose: Mapped[str] = mapped_column(String(20), default="opening", index=True)
    audience_class: Mapped[str | None] = mapped_column(String(4))
    body: Mapped[str] = mapped_column(Text)
    variables_json: Mapped[list[Any] | None]
    requires_ai_hook: Mapped[bool] = mapped_column(Boolean, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # performance cache
    sent_count: Mapped[int] = mapped_column(Integer, default=0)
    replied_count: Mapped[int] = mapped_column(Integer, default=0)
    reply_rate: Mapped[float | None] = mapped_column(Float)


class TemplateVariant(ActorMixin, Model):
    __tablename__ = "template_variants"

    template_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("templates.id", ondelete="CASCADE"), index=True
    )
    label: Mapped[str] = mapped_column(String(10))
    body: Mapped[str] = mapped_column(Text)
    weight: Mapped[int] = mapped_column(Integer, default=1)


class Campaign(ActorMixin, Model):
    __tablename__ = "campaigns"

    name: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20), default="draft", index=True)
    audience_filter_json: Mapped[dict[str, Any] | None]
    template_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("templates.id", ondelete="SET NULL"), index=True
    )
    personalization_mode: Mapped[str] = mapped_column(String(30), default="variables")
    approval_mode: Mapped[str] = mapped_column(String(20), default="review_all")
    window_start: Mapped[datetime | None]
    window_end: Mapped[datetime | None]
    business_hours_json: Mapped[dict[str, Any] | None]
    wa_account_ids_json: Mapped[list[Any] | None]
    daily_cap: Mapped[int | None] = mapped_column(Integer)
    min_gap_seconds: Mapped[int | None] = mapped_column(Integer)
    jitter_pct: Mapped[int | None] = mapped_column(Integer)
    no_links_first: Mapped[bool] = mapped_column(Boolean, default=True)
    dedupe_days: Mapped[int | None] = mapped_column(Integer)
    seed: Mapped[int | None] = mapped_column(Integer)
    launched_at: Mapped[datetime | None]
    launched_by: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    stats_json: Mapped[dict[str, Any] | None]


class CampaignRecipient(Model):
    __tablename__ = "campaign_recipients"

    campaign_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("campaigns.id", ondelete="CASCADE"), index=True
    )
    company_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("companies.id", ondelete="CASCADE"), index=True
    )
    contact_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contacts.id", ondelete="SET NULL"), index=True
    )
    contact_channel_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contact_channels.id", ondelete="SET NULL"), index=True
    )
    variant_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("template_variants.id", ondelete="SET NULL"), index=True
    )
    rendered_text: Mapped[str | None] = mapped_column(Text)
    ai_hook: Mapped[str | None] = mapped_column(Text)
    preflight_json: Mapped[dict[str, Any] | None]
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    send_at: Mapped[datetime | None]
    # messages.campaign_id already points here; no FK constraint back to messages to avoid a table cycle.
    message_id: Mapped[str | None] = mapped_column(String(26), index=True)


class Sequence(ActorMixin, Model):
    __tablename__ = "sequences"

    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class SequenceStep(ActorMixin, Model):
    __tablename__ = "sequence_steps"

    sequence_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("sequences.id", ondelete="CASCADE"), index=True
    )
    step_order: Mapped[int] = mapped_column(Integer, default=0)
    delay_rule: Mapped[str] = mapped_column(String(20), default="days_after_send")
    delay_days: Mapped[int] = mapped_column(Integer, default=3)
    template_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("templates.id", ondelete="SET NULL"), index=True
    )
    stop_on_reply: Mapped[bool] = mapped_column(Boolean, default=True)


class Enrollment(ActorMixin, Model):
    __tablename__ = "enrollments"

    sequence_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("sequences.id", ondelete="CASCADE"), index=True
    )
    company_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("companies.id", ondelete="CASCADE"), index=True
    )
    contact_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contacts.id", ondelete="SET NULL"), index=True
    )
    contact_channel_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contact_channels.id", ondelete="SET NULL"), index=True
    )
    current_step: Mapped[int] = mapped_column(Integer, default=0)
    state: Mapped[str] = mapped_column(String(20), default="active", index=True)
    stop_reason: Mapped[str | None] = mapped_column(String(200))
    next_run_at: Mapped[datetime | None] = mapped_column(index=True)


class ScheduledSend(Model):
    __tablename__ = "scheduled_sends"

    recipient_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("campaign_recipients.id", ondelete="CASCADE"), index=True
    )
    enrollment_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("enrollments.id", ondelete="CASCADE"), index=True
    )
    sequence_step_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("sequence_steps.id", ondelete="SET NULL"), index=True
    )
    wa_account_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("wa_accounts.id", ondelete="SET NULL"), index=True
    )
    send_at: Mapped[datetime]
    status: Mapped[str] = mapped_column(String(20), default="pending")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str | None] = mapped_column(Text)
    locked_at: Mapped[datetime | None]

    __table_args__ = (Index("ix_scheduled_sends_send_at_status", "send_at", "status"),)
