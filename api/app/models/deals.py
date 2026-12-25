"""Pipelines, deals, products and quotes."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy import Boolean, Date, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import ActorMixin, Model


class Pipeline(ActorMixin, Model):
    __tablename__ = "pipelines"

    name: Mapped[str] = mapped_column(String(200))
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)


class PipelineStage(ActorMixin, Model):
    __tablename__ = "pipeline_stages"

    pipeline_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("pipelines.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(200))
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    probability: Mapped[int] = mapped_column(Integer, default=0)
    is_won: Mapped[bool] = mapped_column(Boolean, default=False)
    is_lost: Mapped[bool] = mapped_column(Boolean, default=False)


class Deal(ActorMixin, Model):
    __tablename__ = "deals"

    company_id: Mapped[str] = mapped_column(String(26), ForeignKey("companies.id"), index=True)
    primary_contact_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("contacts.id", ondelete="SET NULL"), index=True
    )
    pipeline_id: Mapped[str | None] = mapped_column(String(26), ForeignKey("pipelines.id"), index=True)
    stage_id: Mapped[str | None] = mapped_column(String(26), ForeignKey("pipeline_stages.id"), index=True)
    title: Mapped[str] = mapped_column(String(300))
    plan: Mapped[str | None] = mapped_column(String(20))
    value_sar: Mapped[float | None] = mapped_column(Float)
    probability: Mapped[int | None] = mapped_column(Integer)
    expected_close_on: Mapped[date | None] = mapped_column(Date)
    lost_reason: Mapped[str | None] = mapped_column(Text)
    won_at: Mapped[datetime | None]
    lost_at: Mapped[datetime | None]
    owner_user_id: Mapped[str | None] = mapped_column(
        String(26), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )


class Product(ActorMixin, Model):
    __tablename__ = "products"

    plan: Mapped[str] = mapped_column(String(20), unique=True)
    name: Mapped[str] = mapped_column(String(200))
    monthly_sar: Mapped[float | None] = mapped_column(Float)
    annual_sar: Mapped[float | None] = mapped_column(Float)
    limits_json: Mapped[dict[str, Any] | None]
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class Quote(ActorMixin, Model):
    __tablename__ = "quotes"

    deal_id: Mapped[str] = mapped_column(String(26), ForeignKey("deals.id", ondelete="CASCADE"), index=True)
    number: Mapped[str] = mapped_column(String(50), unique=True)
    items_json: Mapped[list[Any] | None]
    totals_json: Mapped[dict[str, Any] | None]
    pdf_path: Mapped[str | None] = mapped_column(String(500))
    status: Mapped[str] = mapped_column(String(20), default="draft")
    # notes, valid_days, issued_on, valid_until (older rows kept them in totals_json)
    meta_json: Mapped[dict[str, Any] | None]
