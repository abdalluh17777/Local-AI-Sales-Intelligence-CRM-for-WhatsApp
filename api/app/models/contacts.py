"""Contacts and their channels (phones, e-mails, LinkedIn)."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, Float, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import ActorMixin, Model


class Contact(ActorMixin, Model):
    __tablename__ = "contacts"

    company_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("companies.id", ondelete="CASCADE"), index=True
    )
    full_name: Mapped[str] = mapped_column(String(200))
    name_normalized: Mapped[str] = mapped_column(String(200), index=True)
    role: Mapped[str | None] = mapped_column(String(200))
    is_decision_maker: Mapped[bool] = mapped_column(Boolean, default=False)
    preferred_language: Mapped[str | None] = mapped_column(String(10))
    preferred_channel: Mapped[str | None] = mapped_column(String(20))
    preferred_time: Mapped[str | None] = mapped_column(String(100))
    consent_status: Mapped[str] = mapped_column(String(20), default="unknown", index=True)
    opted_out_at: Mapped[datetime | None]
    notes: Mapped[str | None] = mapped_column(Text)
    # where the contact came from: manual, import, website, ai_suggestion, voice_memo...
    source: Mapped[str | None] = mapped_column(String(100))

    channels: Mapped[list[ContactChannel]] = relationship(
        back_populates="contact",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="[ContactChannel.is_primary.desc(), ContactChannel.created_at]",
    )


class ContactChannel(ActorMixin, Model):
    __tablename__ = "contact_channels"

    contact_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("contacts.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(20), index=True)
    value_raw: Mapped[str] = mapped_column(String(320))
    value_e164: Mapped[str | None] = mapped_column(String(20), index=True)
    # Generic normalised value for duplicate detection: E.164 for phones, lower-case e-mail, normalised URL.
    value_normalized: Mapped[str | None] = mapped_column(String(500), index=True)
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    wa_jid: Mapped[str | None] = mapped_column(String(100), index=True)
    wa_checked_at: Mapped[datetime | None]
    wa_exists: Mapped[bool | None] = mapped_column(Boolean)
    wa_business_name: Mapped[str | None] = mapped_column(String(200))
    source: Mapped[str | None] = mapped_column(String(100))
    confidence: Mapped[float | None] = mapped_column(Float)

    contact: Mapped[Contact] = relationship(back_populates="channels")
