"""Tags, custom fields and saved views."""

from __future__ import annotations

from typing import Any

from sqlalchemy import JSON, Boolean, ForeignKey, Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import ActorMixin, Model


class Tag(ActorMixin, Model):
    __tablename__ = "tags"

    name: Mapped[str] = mapped_column(String(100), unique=True)
    color: Mapped[str | None] = mapped_column(String(20))


class EntityTag(ActorMixin, Model):
    __tablename__ = "entity_tags"

    entity_type: Mapped[str] = mapped_column(String(20))
    entity_id: Mapped[str] = mapped_column(String(26))
    tag_id: Mapped[str] = mapped_column(String(26), ForeignKey("tags.id", ondelete="CASCADE"), index=True)

    __table_args__ = (
        UniqueConstraint("entity_type", "entity_id", "tag_id", name="uq_entity_tags_entity_tag"),
        Index("ix_entity_tags_entity", "entity_type", "entity_id"),
    )


class CustomField(ActorMixin, Model):
    __tablename__ = "custom_fields"

    entity_type: Mapped[str] = mapped_column(String(20), index=True)
    key: Mapped[str] = mapped_column(String(50))
    label_ar: Mapped[str] = mapped_column(String(200))
    type: Mapped[str] = mapped_column(String(20))
    options: Mapped[list[Any] | None]
    is_required: Mapped[bool] = mapped_column(Boolean, default=False)
    order: Mapped[int] = mapped_column("sort_order", Integer, default=0)

    __table_args__ = (UniqueConstraint("entity_type", "key", name="uq_custom_fields_entity_key"),)


class CustomFieldValue(ActorMixin, Model):
    __tablename__ = "custom_field_values"

    field_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("custom_fields.id", ondelete="CASCADE"), index=True
    )
    entity_type: Mapped[str] = mapped_column(String(20))
    entity_id: Mapped[str] = mapped_column(String(26))
    value_json: Mapped[Any] = mapped_column(JSON, nullable=True)

    __table_args__ = (
        UniqueConstraint("field_id", "entity_id", name="uq_custom_field_values_field_entity"),
        Index("ix_custom_field_values_entity", "entity_type", "entity_id"),
    )


class SavedView(ActorMixin, Model):
    __tablename__ = "saved_views"

    entity_type: Mapped[str] = mapped_column(String(20), index=True)
    name: Mapped[str] = mapped_column(String(200))
    filters_json: Mapped[dict[str, Any] | None]
    columns_json: Mapped[Any] = mapped_column(JSON, nullable=True)
    sort_json: Mapped[Any] = mapped_column(JSON, nullable=True)
    owner_user_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    is_shared: Mapped[bool] = mapped_column(Boolean, default=False)
