"""Pipelines and stages (admin writes) and the product catalogue."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.core.deps import DB, AdminCtx, CurrentUser
from app.models.deals import Pipeline
from app.schemas.common import ERROR_RESPONSES
from app.schemas.deals import (
    PipelineCreateIn,
    PipelineOut,
    PipelinePatchIn,
    ProductOut,
    StageCreateIn,
    StagePatchIn,
    StageReorderIn,
)
from app.services import pipelines
from app.services.common import get_or_404

router = APIRouter(tags=["pipelines"], responses=ERROR_RESPONSES)


def _out(db: Session, pipeline_id: str) -> PipelineOut:
    return pipelines.to_out(db, get_or_404(db, Pipeline, pipeline_id, "خط المبيعات"))


@router.get("/pipelines", response_model=list[PipelineOut])
def list_pipelines(db: DB, user: CurrentUser) -> list[PipelineOut]:
    return pipelines.list_pipelines(db)


@router.post("/pipelines", response_model=PipelineOut, status_code=201)
def create_pipeline(body: PipelineCreateIn, db: DB, ctx: AdminCtx) -> PipelineOut:
    """Without ``stages`` the default stages are copied."""

    pipeline = pipelines.create_pipeline(db, ctx, body)
    db.commit()
    return pipelines.to_out(db, pipeline)


@router.get("/pipelines/{pipeline_id}", response_model=PipelineOut)
def get_pipeline(pipeline_id: str, db: DB, user: CurrentUser) -> PipelineOut:
    return _out(db, pipeline_id)


@router.patch("/pipelines/{pipeline_id}", response_model=PipelineOut)
def update_pipeline(pipeline_id: str, body: PipelinePatchIn, db: DB, ctx: AdminCtx) -> PipelineOut:
    pipeline = pipelines.update_pipeline(db, ctx, pipeline_id, body)
    db.commit()
    return pipelines.to_out(db, pipeline)


@router.delete("/pipelines/{pipeline_id}", status_code=204, response_class=Response)
def delete_pipeline(pipeline_id: str, db: DB, ctx: AdminCtx) -> Response:
    pipelines.delete_pipeline(db, ctx, pipeline_id)
    db.commit()
    return Response(status_code=204)


@router.post("/pipelines/{pipeline_id}/stages", response_model=PipelineOut, status_code=201)
def add_stage(pipeline_id: str, body: StageCreateIn, db: DB, ctx: AdminCtx) -> PipelineOut:
    pipelines.add_stage(db, ctx, pipeline_id, body)
    db.commit()
    return _out(db, pipeline_id)


@router.post("/pipelines/{pipeline_id}/stages/reorder", response_model=PipelineOut)
def reorder_stages(pipeline_id: str, body: StageReorderIn, db: DB, ctx: AdminCtx) -> PipelineOut:
    pipelines.reorder_stages(db, ctx, pipeline_id, body.stage_ids)
    db.commit()
    return _out(db, pipeline_id)


@router.patch("/pipelines/{pipeline_id}/stages/{stage_id}", response_model=PipelineOut)
def update_stage(pipeline_id: str, stage_id: str, body: StagePatchIn, db: DB, ctx: AdminCtx) -> PipelineOut:
    """Rename a stage or change its probability / won / lost flags."""

    pipelines.update_stage(db, ctx, pipeline_id, stage_id, body)
    db.commit()
    return _out(db, pipeline_id)


@router.delete("/pipelines/{pipeline_id}/stages/{stage_id}", response_model=PipelineOut)
def delete_stage(pipeline_id: str, stage_id: str, db: DB, ctx: AdminCtx) -> PipelineOut:
    pipelines.delete_stage(db, ctx, pipeline_id, stage_id)
    db.commit()
    return _out(db, pipeline_id)


@router.get("/products", response_model=list[ProductOut])
def list_products(db: DB, user: CurrentUser) -> list[ProductOut]:
    """Plans from memar.example: ``monthly_sar`` is the monthly equivalent of the annual subscription."""

    return [ProductOut.model_validate(p) for p in pipelines.products(db)]
