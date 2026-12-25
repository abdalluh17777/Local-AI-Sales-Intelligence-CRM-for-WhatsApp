"""Companies (the accounts being sold to)."""

from __future__ import annotations

from typing import Any

from sqlalchemy import Boolean, Float, ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import ActorMixin, Model


class Company(ActorMixin, Model):
    __tablename__ = "companies"

    name: Mapped[str] = mapped_column(String(300))
    name_normalized: Mapped[str] = mapped_column(String(300), index=True)
    legal_name: Mapped[str | None] = mapped_column(String(300))
    type: Mapped[str | None] = mapped_column(String(100))
    city: Mapped[str | None] = mapped_column(String(100), index=True)
    region: Mapped[str | None] = mapped_column(String(100))
    website: Mapped[str | None] = mapped_column(String(500))
    linkedin: Mapped[str | None] = mapped_column(String(500))
    general_phone: Mapped[str | None] = mapped_column(String(200))
    general_email: Mapped[str | None] = mapped_column(String(320))
    lifecycle_stage: Mapped[str] = mapped_column(String(20), default="lead", index=True)
    audit_class: Mapped[str | None] = mapped_column(String(4), index=True)
    fit_score: Mapped[float | None] = mapped_column(Float)
    targeting_decision: Mapped[str | None] = mapped_column(String(200))
    owner_user_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    source: Mapped[str | None] = mapped_column(String(200))
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    research_json: Mapped[dict[str, Any] | None]
    notes_summary: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (Index("ix_companies_archived_updated", "is_archived", "updated_at"),)
