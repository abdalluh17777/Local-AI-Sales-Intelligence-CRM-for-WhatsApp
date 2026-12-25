"""Declarative base, UTC datetime type and the common column mixins."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, DateTime, ForeignKey, MetaData, String
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase, Mapped, declared_attr, mapped_column
from sqlalchemy.types import TypeDecorator

from app.core.ids import new_id
from app.core.time import now_utc

NAMING_CONVENTION = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class UTCDateTime(TypeDecorator[datetime]):
    """Timezone-aware datetime stored as UTC.

    SQLite has no timezone support: aware values are converted to UTC and stored naive; values read back are
    tagged UTC again, so application code only ever sees aware UTC datetimes.
    """

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)
    type_annotation_map = {
        datetime: UTCDateTime(),
        dict[str, Any]: JSON(),
        list[Any]: JSON(),
    }


def user_fk(nullable: bool = True, index: bool = True) -> Mapped[str | None]:
    return mapped_column(
        String(26), ForeignKey("users.id", ondelete="SET NULL"), nullable=nullable, index=index
    )


class IdMixin:
    id: Mapped[str] = mapped_column(String(26), primary_key=True, default=new_id)


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now_utc, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), default=now_utc, onupdate=now_utc, nullable=False
    )


class ActorMixin:
    @declared_attr
    def created_by(cls) -> Mapped[str | None]:  # noqa: N805
        return mapped_column(
            String(26), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
        )

    @declared_attr
    def updated_by(cls) -> Mapped[str | None]:  # noqa: N805
        return mapped_column(
            String(26), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
        )


class Model(IdMixin, TimestampMixin, Base):
    """Abstract base for every table: ULID ``id``, ``created_at``, ``updated_at``."""

    __abstract__ = True
