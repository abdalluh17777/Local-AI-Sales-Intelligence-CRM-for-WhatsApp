"""Campaigns (``/api/campaigns``): wizard steps, review grid, launch and live control."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Query
from fastapi.responses import Response

from app.campaigns import dispatcher, service
from app.campaigns.schemas import (
    ApproveOut,
    AudienceIn,
    AudienceOut,
    CampaignCreateIn,
    CampaignOut,
    CampaignPage,
    CampaignPatchIn,
    MonitorOut,
    PlanIn,
    PlanOut,
    RecipientOut,
    RecipientPage,
    RecipientPatchIn,
    RenderOut,
    ResultsOut,
    ResumeOut,
    SendNowOut,
)
from app.core.deps import DB, CurrentUser, Paging, RequestCtx, split_multi
from app.schemas.common import ERROR_RESPONSES
from app.wa.db import WaCtx

router = APIRouter(prefix="/campaigns", tags=["campaigns"], responses=ERROR_RESPONSES)


@router.get("", response_model=CampaignPage)
def list_campaigns(
    db: DB, user: CurrentUser, paging: Paging, status: Annotated[list[str] | None, Query()] = None
) -> dict[str, Any]:
    rows, total = service.list_campaigns(db, split_multi(status), paging.page, paging.page_size)
    return {
        "items": [service.campaign_dict(db, c) for c in rows],
        "total": total,
        "page": paging.page,
        "page_size": paging.page_size,
    }


@router.post("", response_model=CampaignOut, status_code=201)
def create_campaign(body: CampaignCreateIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    c = service.create_campaign(db, ctx, body.values(exclude_unset=False))
    db.commit()
    return service.campaign_dict(db, c)


@router.get("/{campaign_id}", response_model=CampaignOut)
def get_campaign(campaign_id: str, db: DB, user: CurrentUser) -> dict[str, Any]:
    return service.campaign_dict(db, service.get_campaign(db, campaign_id))


@router.patch("/{campaign_id}", response_model=CampaignOut)
def update_campaign(campaign_id: str, body: CampaignPatchIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    c = service.update_campaign(db, ctx, campaign_id, body.values())
    db.commit()
    return service.campaign_dict(db, c)


@router.delete("/{campaign_id}", status_code=204, response_class=Response)
def delete_campaign(campaign_id: str, db: DB, ctx: RequestCtx) -> Response:
    service.delete_campaign(db, ctx, campaign_id)
    db.commit()
    return Response(status_code=204)


@router.post("/{campaign_id}/audience", response_model=AudienceOut)
def set_audience(campaign_id: str, body: AudienceIn, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    """Resolve recipients (one channel per company); replaces the previous audience."""

    result = service.set_audience(db, ctx, campaign_id, body.filter.model_dump(exclude_none=True))
    db.commit()
    return result


@router.post("/{campaign_id}/plan", response_model=PlanOut)
def plan(campaign_id: str, db: DB, ctx: RequestCtx, body: PlanIn | None = None) -> dict[str, Any]:
    """Compute ``send_at`` per recipient; 409 ``window_too_small`` with ``suggested_window_end``."""

    result = service.plan_campaign(db, ctx, campaign_id, body.values() if body else {})
    db.commit()
    return result


@router.post("/{campaign_id}/render", response_model=RenderOut)
async def render(campaign_id: str, ctx: WaCtx) -> dict[str, Any]:
    """Render every recipient (variant by weight, AI hook when enabled) and run the pre-flight."""

    return await service.render_campaign(campaign_id, ctx)


@router.get("/{campaign_id}/recipients", response_model=RecipientPage)
def list_recipients(
    campaign_id: str,
    db: DB,
    user: CurrentUser,
    paging: Paging,
    status: Annotated[list[str] | None, Query()] = None,
    color: Annotated[list[str] | None, Query()] = None,
) -> dict[str, Any]:
    items, total, by_color = service.list_recipients(
        db, campaign_id, split_multi(status), split_multi(color), paging.page, paging.page_size
    )
    return {
        "items": items,
        "total": total,
        "page": paging.page,
        "page_size": paging.page_size,
        "counts_by_color": by_color,
    }


@router.patch("/{campaign_id}/recipients/{recipient_id}", response_model=RecipientOut)
async def patch_recipient(
    campaign_id: str, recipient_id: str, body: RecipientPatchIn, ctx: WaCtx
) -> dict[str, Any]:
    """Edit the final text (pre-flight re-runs) and/or approve / exclude. Red cannot be approved (409)."""

    return await service.patch_recipient(campaign_id, recipient_id, body.model_dump(exclude_none=True), ctx)


@router.post("/{campaign_id}/approve-all-green", response_model=ApproveOut)
def approve_all_green(campaign_id: str, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    result = service.approve_all_green(db, ctx, campaign_id)
    db.commit()
    return result


@router.post("/{campaign_id}/launch", response_model=CampaignOut)
def launch(campaign_id: str, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    """Needs zero pending recipients and a connected account; creates the scheduled sends."""

    c = service.launch(db, ctx, campaign_id)
    db.commit()
    return service.campaign_dict(db, c)


@router.post("/{campaign_id}/pause", response_model=CampaignOut)
def pause(campaign_id: str, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    c = service.pause(db, ctx, campaign_id)
    db.commit()
    return service.campaign_dict(db, c)


@router.post("/{campaign_id}/resume", response_model=ResumeOut)
def resume(campaign_id: str, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    """Overdue slots are re-planned forward from now."""

    result = service.resume(db, ctx, campaign_id)
    db.commit()
    return {"campaign": service.campaign_dict(db, result["campaign"]), "replanned": result["replanned"]}


@router.post("/{campaign_id}/abort", response_model=CampaignOut)
def abort(campaign_id: str, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    c = service.abort(db, ctx, campaign_id)
    db.commit()
    return service.campaign_dict(db, c)


@router.post("/{campaign_id}/send-next-now", response_model=SendNowOut)
async def send_next_now(campaign_id: str, ctx: WaCtx) -> dict[str, Any]:
    """Manual pacing: send the next scheduled message now (gap and business hours are not applied). Audited as
    ``campaign.send_next_now`` with the actor."""

    return await dispatcher.send_next_now(campaign_id, ctx)


@router.get("/{campaign_id}/monitor", response_model=MonitorOut)
def monitor(campaign_id: str, db: DB, user: CurrentUser) -> dict[str, Any]:
    """Counts by status, next sends, planned-vs-sent per hour, recent log, account caps."""

    return service.monitor(db, campaign_id)


@router.get("/{campaign_id}/results", response_model=ResultsOut)
def results(campaign_id: str, db: DB, user: CurrentUser) -> dict[str, Any]:
    """Funnel (sent, delivered, read, replied, opted_out, failed) overall and per variant."""

    return service.results(db, campaign_id)


@router.post("/{campaign_id}/rerun-excluded", response_model=CampaignOut, status_code=201)
def rerun_excluded(campaign_id: str, db: DB, ctx: RequestCtx) -> dict[str, Any]:
    c = service.rerun_excluded(db, ctx, campaign_id)
    db.commit()
    return service.campaign_dict(db, c)
