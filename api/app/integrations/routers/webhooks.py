"""Outbound webhooks (``/api/webhooks``, admin only): CRUD, recent deliveries and a signed test call."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Query
from fastapi.responses import Response
from sqlalchemy import func, select

from app.core.deps import DB, AdminCtx
from app.integrations import webhooks
from app.integrations.events import EVENTS
from app.integrations.schemas import (
    DeliveryOut,
    EventInfo,
    WebhookCreateIn,
    WebhookOut,
    WebhookPatchIn,
    WebhookTestOut,
)
from app.models.integrations import OutboundWebhook, WebhookDelivery
from app.schemas.common import ERROR_RESPONSES
from app.wa.db import WaAdminCtx

router = APIRouter(prefix="/webhooks", tags=["integrations"], responses=ERROR_RESPONSES)


def _out(db: Any, row: OutboundWebhook, show_secret: bool = False) -> dict[str, Any]:
    counts = dict(
        db.execute(
            select(WebhookDelivery.status, func.count(WebhookDelivery.id))
            .where(WebhookDelivery.webhook_id == row.id)
            .group_by(WebhookDelivery.status)
        ).all()
    )
    return {
        "id": row.id,
        "url": row.url,
        "events": list(row.events_json or []),
        "is_active": row.is_active,
        "secret": row.secret if show_secret else None,
        "secret_hint": (row.secret or "")[:4] + "…",
        "last_status": row.last_status,
        "last_delivered_at": row.last_delivered_at,
        "failures": row.failures or 0,
        "pending": int(counts.get("pending", 0)),
        "failed": int(counts.get("failed", 0)),
        "is_local": bool(row.is_local),
        "allow_private": bool(row.allow_private),
        "created_at": row.created_at,
        "created_by": row.created_by,
    }


@router.get("/events", response_model=list[EventInfo])
def list_events(ctx: AdminCtx) -> list[dict[str, str]]:
    return [{"event": k, "label_ar": v} for k, v in EVENTS.items()]


@router.get("", response_model=list[WebhookOut])
def list_webhooks(db: DB, ctx: AdminCtx) -> list[dict[str, Any]]:
    return [_out(db, w) for w in webhooks.list_webhooks(db)]


@router.post("", response_model=WebhookOut, status_code=201)
def create_webhook(body: WebhookCreateIn, db: DB, ctx: AdminCtx) -> dict[str, Any]:
    """The answer carries the signing ``secret`` (shown again only after ``rotate_secret``)."""

    row = webhooks.create_webhook(db, ctx, body.model_dump())
    db.commit()
    return _out(db, row, show_secret=True)


@router.get("/{webhook_id}", response_model=WebhookOut)
def get_webhook(webhook_id: str, db: DB, ctx: AdminCtx) -> dict[str, Any]:
    return _out(db, webhooks.get_webhook(db, webhook_id))


@router.patch("/{webhook_id}", response_model=WebhookOut)
def update_webhook(webhook_id: str, body: WebhookPatchIn, db: DB, ctx: AdminCtx) -> dict[str, Any]:
    row = webhooks.update_webhook(db, ctx, webhook_id, body.model_dump(exclude_unset=True))
    db.commit()
    return _out(db, row, show_secret=bool(body.rotate_secret))


@router.delete("/{webhook_id}", status_code=204, response_class=Response)
def delete_webhook(webhook_id: str, db: DB, ctx: AdminCtx) -> Response:
    webhooks.delete_webhook(db, ctx, webhook_id)
    db.commit()
    return Response(status_code=204)


@router.get("/{webhook_id}/deliveries", response_model=list[DeliveryOut])
def list_deliveries(
    webhook_id: str, db: DB, ctx: AdminCtx, limit: Annotated[int, Query(ge=1, le=200)] = 50
) -> list[DeliveryOut]:
    webhooks.get_webhook(db, webhook_id)
    return [
        DeliveryOut.model_validate(d, from_attributes=True)
        for d in webhooks.deliveries(db, webhook_id, limit)
    ]


@router.post("/{webhook_id}/test", response_model=WebhookTestOut)
async def test_webhook(webhook_id: str, ctx: WaAdminCtx) -> dict[str, Any]:
    """Send a signed ``webhook.test`` event now and report the subscriber's answer."""

    return await webhooks.send_test(webhook_id, ctx)
