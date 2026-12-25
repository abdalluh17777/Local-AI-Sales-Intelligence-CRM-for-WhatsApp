"""Timeline: activities, notes, tasks, attachments."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import ActorMixin, Model


class Activity(ActorMixin, Model):
    __tablename__ = "activities"

    kind: Mapped[str] = mapped_column(String(40), index=True)
    company_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("companies.id", ondelete="CASCADE"), index=True
    )
    contact_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contacts.id", ondelete="SET NULL"), index=True
    )
    deal_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("deals.id", ondelete="SET NULL"), index=True
    )
    ref_table: Mapped[str | None] = mapped_column(String(50))
    ref_id: Mapped[str | None] = mapped_column(String(26))
    summary: Mapped[str | None] = mapped_column(Text)
    payload_json: Mapped[dict[str, Any] | None]
    occurred_at: Mapped[datetime] = mapped_column(index=True)
    actor_user_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )

    __table_args__ = (
        Index("ix_activities_company_occurred", "company_id", "occurred_at"),
        Index("ix_activities_ref", "ref_table", "ref_id"),
    )


class Note(ActorMixin, Model):
    __tablename__ = "notes"

    entity_type: Mapped[str] = mapped_column(String(20))
    entity_id: Mapped[str] = mapped_column(String(26))
    body_md: Mapped[str] = mapped_column(Text)
    is_pinned: Mapped[bool] = mapped_column(Boolean, default=False)

    __table_args__ = (Index("ix_notes_entity", "entity_type", "entity_id"),)


class Task(ActorMixin, Model):
    __tablename__ = "tasks"

    title: Mapped[str] = mapped_column(String(300))
    description: Mapped[str | None] = mapped_column(Text)
    due_at: Mapped[datetime | None]
    priority: Mapped[str] = mapped_column(String(10), default="medium")
    status: Mapped[str] = mapped_column(String(20), default="open")
    kind: Mapped[str] = mapped_column(String(20), default="other")
    company_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("companies.id", ondelete="CASCADE"), index=True
    )
    contact_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contacts.id", ondelete="SET NULL"), index=True
    )
    deal_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("deals.id", ondelete="SET NULL"), index=True
    )
    assignee_user_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    completed_at: Mapped[datetime | None]
    reminder_at: Mapped[datetime | None] = mapped_column(index=True)
    recurrence_rule: Mapped[str | None] = mapped_column(String(200))

    __table_args__ = (Index("ix_tasks_due_status", "due_at", "status"),)


class Attachment(ActorMixin, Model):
    __tablename__ = "attachments"

    entity_type: Mapped[str] = mapped_column(String(20))
    entity_id: Mapped[str] = mapped_column(String(26))
    file_name: Mapped[str] = mapped_column(String(300))
    mime: Mapped[str | None] = mapped_column(String(100))
    size: Mapped[int | None] = mapped_column(Integer)
    sha256: Mapped[str | None] = mapped_column(String(64), index=True)
    stored_path: Mapped[str] = mapped_column(String(500))

    __table_args__ = (Index("ix_attachments_entity", "entity_type", "entity_id"),)
