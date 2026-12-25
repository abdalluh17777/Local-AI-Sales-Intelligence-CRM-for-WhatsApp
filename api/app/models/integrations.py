"""Integrations: API tokens for the REST API, outbound webhooks and their delivery queue."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Boolean, ForeignKey, Integer, String, Text, false
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Model, user_fk


class ApiToken(Model):
    """A bearer token for ``Authorization: Bearer <token>``. Only ``sha256(token)`` is stored; the plain token
    is shown once, when it is created. ``scopes_json``: ``["intake"]`` (the website form only, the default),
    ``["read"]`` (GET only), ``["intake", "read"]`` or ``["read", "write"]``."""

    __tablename__ = "api_tokens"

    name: Mapped[str] = mapped_column(String(100))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    token_prefix: Mapped[str | None] = mapped_column(String(16))
    scopes_json: Mapped[Any] = mapped_column(JSON, nullable=True)
    created_by: Mapped[str | None] = user_fk()
    last_used_at: Mapped[datetime | None]
    expires_at: Mapped[datetime | None]
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class OutboundWebhook(Model):
    """A subscriber URL; deliveries are signed with ``secret`` (HMAC-SHA256 over ``timestamp.body``)."""

    __tablename__ = "outbound_webhooks"

    url: Mapped[str] = mapped_column(String(500))
    secret: Mapped[str] = mapped_column(String(100))
    events_json: Mapped[Any] = mapped_column(JSON, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[str | None] = user_fk()
    last_status: Mapped[str | None] = mapped_column(String(100))
    last_delivered_at: Mapped[datetime | None]
    failures: Mapped[int] = mapped_column(Integer, default=0)
    #: the URL points at this machine / the local network (shown with a warning),
    # and whether the admin allowed a link-local or metadata address (refused otherwise)
    is_local: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    allow_private: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())


class WebhookDelivery(Model):
    """One event for one webhook: ``pending`` -> ``delivered`` | ``failed`` (after the retry schedule)."""

    __tablename__ = "webhook_deliveries"

    webhook_id: Mapped[str] = mapped_column(
        String(26), ForeignKey("outbound_webhooks.id", ondelete="CASCADE"), index=True
    )
    event: Mapped[str] = mapped_column(String(60), index=True)
    payload_json: Mapped[dict[str, Any] | None]
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime | None] = mapped_column(index=True)
    response_code: Mapped[int | None] = mapped_column(Integer)
    last_error: Mapped[str | None] = mapped_column(Text)
    delivered_at: Mapped[datetime | None]
