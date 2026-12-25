"""Deals: CRUD, stage moves, won/lost, Kanban board, forecast."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Query
from fastapi.responses import Response

from app.core.deps import DB, CurrentUser, Paging, RequestCtx, split_multi
from app.models.deals import Deal
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.deals import (
    BoardOut,
    DealCreateIn,
    DealLostIn,
    DealMoveIn,
    DealOut,
    DealPatchIn,
    ForecastOut,
)
from app.services import deals
from app.services.common import get_or_404

router = APIRouter(prefix="/deals", tags=["deals"], responses=ERROR_RESPONSES)

Status = Literal["open", "won", "lost"]


@router.get("", response_model=Page[DealOut])
def list_deals(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    company_id: str | None = None,
    owner_user_id: str | None = None,
    stage_id: Annotated[list[str] | None, Query()] = None,
    plan: Annotated[list[str] | None, Query()] = None,
    status: Status | None = None,
    pipeline_id: str | None = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
) -> Page[DealOut]:
    items, total = deals.list_deals(
        db,
        paging,
        company_id=company_id,
        owner_user_id=owner_user_id,
        stage_id=split_multi(stage_id),
        plan=split_multi(plan),
        status=status,
        pipeline_id=pipeline_id,
        q=q,
    )
    return Page[DealOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.get("/board", response_model=BoardOut)
def board(
    db: DB,
    user: CurrentUser,
    pipeline_id: str | None = None,
    owner_user_id: str | None = None,
    plan: Annotated[list[str] | None, Query()] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    status: Annotated[
        Literal["open", "won", "lost"] | None, Query(description="only open / won / lost deals")
    ] = None,
) -> BoardOut:
    """Stages (in order) with their deals, counts, totals and weighted totals."""

    return deals.board(
        db, pipeline_id, owner_user_id=owner_user_id, plan=split_multi(plan), q=q, status=status
    )


@router.get("/forecast", response_model=ForecastOut)
def forecast(
    db: DB,
    user: CurrentUser,
    months: Annotated[int, Query(ge=1, le=24)] = 3,
    owner_user_id: str | None = None,
    pipeline_id: str | None = None,
) -> ForecastOut:
    """Open deals by expected close month: value and value x probability."""

    return deals.forecast(db, months, owner_user_id=owner_user_id, pipeline_id=pipeline_id)


@router.post("", response_model=DealOut, status_code=201)
def create_deal(body: DealCreateIn, db: DB, ctx: RequestCtx) -> DealOut:
    """Defaults: default pipeline, its first open stage, the stage probability, value from ``products``."""

    deal = deals.create_deal(db, ctx, body)
    db.commit()
    return deals.to_out(db, deal)


@router.get("/{deal_id}", response_model=DealOut)
def get_deal(deal_id: str, db: DB, user: CurrentUser) -> DealOut:
    return deals.to_out(db, get_or_404(db, Deal, deal_id, "الصفقة"))


@router.patch("/{deal_id}", response_model=DealOut)
def update_deal(deal_id: str, body: DealPatchIn, db: DB, ctx: RequestCtx) -> DealOut:
    deal = deals.update_deal(db, ctx, deal_id, body)
    db.commit()
    return deals.to_out(db, deal)


@router.delete("/{deal_id}", status_code=204, response_class=Response)
def delete_deal(deal_id: str, db: DB, ctx: RequestCtx) -> Response:
    deals.delete_deal(db, ctx, deal_id)
    db.commit()
    return Response(status_code=204)


@router.post("/{deal_id}/move", response_model=DealOut)
def move(deal_id: str, body: DealMoveIn, db: DB, ctx: RequestCtx) -> DealOut:
    """Move to a stage (activity ``stage_change``); a won/lost stage behaves like /won and /lost."""

    deal = deals.move(db, ctx, deal_id, body.stage_id, body.probability, body.lost_reason)
    db.commit()
    return deals.to_out(db, deal)


@router.post("/{deal_id}/won", response_model=DealOut)
def won(deal_id: str, db: DB, ctx: RequestCtx) -> DealOut:
    """Won: ``won_at`` set, probability 100, company lifecycle -> customer."""

    deal = deals.mark_won(db, ctx, deal_id)
    db.commit()
    return deals.to_out(db, deal)


@router.post("/{deal_id}/lost", response_model=DealOut)
def lost(deal_id: str, body: DealLostIn, db: DB, ctx: RequestCtx) -> DealOut:
    """Lost: company lifecycle -> lost only when it has no other open (or won) deal."""

    deal = deals.mark_lost(db, ctx, deal_id, body.lost_reason)
    db.commit()
    return deals.to_out(db, deal)
