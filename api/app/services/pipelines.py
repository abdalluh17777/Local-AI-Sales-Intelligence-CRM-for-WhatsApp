"""Pipelines and stages (admin CRUD, reorder), the default «المبيعات» pipeline and the products check.

Both the default pipeline and the product correction run at every startup (``plugins.on_startup``) and are
idempotent: the pipeline is created only when no pipeline exists, product rows are corrected only when they
differ from ``EXPECTED_PRODUCTS``.
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core import plugins
from app.core.deps import Ctx
from app.core.errors import AppError, conflict
from app.db.session import write_session
from app.models.deals import Deal, Pipeline, PipelineStage, Product
from app.schemas.deals import (
    PipelineCreateIn,
    PipelineOut,
    PipelinePatchIn,
    StageCreateIn,
    StageIn,
    StageOut,
    StagePatchIn,
)
from app.services import audit
from app.services.common import get_or_404

log = logging.getLogger("app.pipelines")

DEFAULT_PIPELINE_NAME = "المبيعات"
# (name, probability %, is_won, is_lost) in board order
DEFAULT_STAGES: tuple[tuple[str, int, bool, bool], ...] = (
    ("جديد", 5, False, False),
    ("تم التواصل", 10, False, False),
    ("رد مهتم", 25, False, False),
    ("تأهيل", 40, False, False),
    ("عرض/ديمو", 60, False, False),
    ("عرض سعر", 75, False, False),
    ("تفاوض", 85, False, False),
    ("مكسوبة", 100, True, False),
    ("مفقودة", 0, False, True),
)
PIPELINE_FIELDS = ("name", "is_default", "sort_order")
STAGE_FIELDS = ("name", "sort_order", "probability", "is_won", "is_lost")

# --------------------------------------------------------------------------------------------------------
# Demo products (fictional prices). The subscription is annual: ``annual_sar`` is the contract price and
# ``monthly_sar`` its monthly equivalent, which is also the price of one month of the paid trial.
# --------------------------------------------------------------------------------------------------------
_COMMON_LIMITS: dict[str, Any] = {
    "projects": "unlimited",
    "free_external_accounts": True,  # buyers, tenants and contractors
    "billing": "annual",
    "monthly_is_annual_equivalent": True,
    "monthly_label_ar": "المعادل الشهري للاشتراك السنوي",
}
EXPECTED_PRODUCTS: dict[str, dict[str, Any]] = {
    "basic": {
        "name": "الأساسية",
        "monthly_sar": 1250.0,
        "annual_sar": 15000.0,
        "limits_json": {
            **_COMMON_LIMITS,
            "active_units": 100,
            "users": 10,
            "rental_units": 50,
            "maintenance_requests_per_month": 100,
            "storage_gb": 500,
            "trial_month_sar": 1250.0,
        },
    },
    "professional": {
        "name": "المحترفة",
        "monthly_sar": 2750.0,
        "annual_sar": 33000.0,
        "limits_json": {
            **_COMMON_LIMITS,
            "active_units": 400,
            "users": 20,
            "rental_units": 200,
            "maintenance_requests_per_month": 400,
            "storage_gb": 1000,
            "trial_month_sar": 2750.0,
        },
    },
    "enterprise": {
        "name": "المؤسسات",
        "monthly_sar": None,
        "annual_sar": None,
        "limits_json": {
            "projects": "unlimited",
            "free_external_accounts": True,
            "billing": "annual",
            "pricing": "on_request",
            "price_label_ar": "حسب الطلب",
        },
    },
    "trial": {
        "name": "تجربة مدفوعة 3 أشهر",
        "monthly_sar": None,
        "annual_sar": None,
        "limits_json": {
            "months": 3,
            "priced_as": "monthly_price_of_chosen_plan",
            "deducted_from_annual_contract": True,
            "plans": ["basic", "professional"],
        },
    },
}


def ensure_products(session: Session) -> list[str]:
    """Insert missing plans and correct rows that differ from ``EXPECTED_PRODUCTS``; returns changed plans."""

    rows = {p.plan: p for p in session.scalars(select(Product))}
    changed: list[str] = []
    for plan, expected in EXPECTED_PRODUCTS.items():
        row = rows.get(plan)
        if row is None:
            session.add(Product(plan=plan, is_active=True, **expected))
            changed.append(plan)
            continue
        dirty = False
        for key in ("name", "monthly_sar", "annual_sar"):
            if getattr(row, key) != expected[key]:
                setattr(row, key, expected[key])
                dirty = True
        limits = dict(row.limits_json or {})
        merged = {**limits, **expected["limits_json"]}
        if merged != limits:
            row.limits_json = merged
            dirty = True
        if dirty:
            changed.append(plan)
    if changed:
        session.flush()
        log.info("product catalogue corrected: %s", ", ".join(changed))
    return changed


def products(session: Session) -> list[Product]:
    order = {p: i for i, p in enumerate(EXPECTED_PRODUCTS)}
    return sorted(session.scalars(select(Product)), key=lambda p: order.get(p.plan, 99))


def product_for(session: Session, plan: str | None) -> Product | None:
    if not plan:
        return None
    return session.scalar(select(Product).where(Product.plan == plan))


# --------------------------------------------------------------------------------------------------------
# Default pipeline
# --------------------------------------------------------------------------------------------------------
def seed_default_pipeline(session: Session) -> Pipeline | None:
    if session.scalar(select(func.count(Pipeline.id))):
        return None
    pipeline = Pipeline(name=DEFAULT_PIPELINE_NAME, is_default=True, sort_order=0)
    session.add(pipeline)
    session.flush()
    for order, (name, probability, is_won, is_lost) in enumerate(DEFAULT_STAGES):
        session.add(
            PipelineStage(
                pipeline_id=pipeline.id,
                name=name,
                sort_order=order,
                probability=probability,
                is_won=is_won,
                is_lost=is_lost,
            )
        )
    session.flush()
    return pipeline


def seed_sales_reference(session: Session) -> None:
    seed_default_pipeline(session)
    ensure_products(session)


@plugins.on_startup
def _seed_on_startup() -> None:
    try:
        with write_session() as session:
            seed_sales_reference(session)
    except Exception:  # never block the API start-up
        log.exception("sales reference seeding failed")


# --------------------------------------------------------------------------------------------------------
# Reads
# --------------------------------------------------------------------------------------------------------
def stages_of(session: Session, pipeline_id: str) -> list[PipelineStage]:
    return list(
        session.scalars(
            select(PipelineStage)
            .where(PipelineStage.pipeline_id == pipeline_id)
            .order_by(PipelineStage.sort_order, PipelineStage.created_at)
        )
    )


def to_out(session: Session, pipeline: Pipeline) -> PipelineOut:
    out = PipelineOut.model_validate(pipeline)
    out.stages = [StageOut.model_validate(s) for s in stages_of(session, pipeline.id)]
    return out


def list_pipelines(session: Session) -> list[PipelineOut]:
    rows = session.scalars(select(Pipeline).order_by(Pipeline.sort_order, Pipeline.created_at))
    return [to_out(session, p) for p in rows]


def default_pipeline(session: Session) -> Pipeline:
    pipeline = session.scalar(
        select(Pipeline).order_by(Pipeline.is_default.desc(), Pipeline.sort_order, Pipeline.created_at)
    )
    if pipeline is None:
        pipeline = seed_default_pipeline(session)
    assert pipeline is not None
    return pipeline


def won_stage(session: Session, pipeline_id: str) -> PipelineStage | None:
    return next((s for s in stages_of(session, pipeline_id) if s.is_won), None)


def lost_stage(session: Session, pipeline_id: str) -> PipelineStage | None:
    return next((s for s in stages_of(session, pipeline_id) if s.is_lost), None)


def first_open_stage(session: Session, pipeline_id: str) -> PipelineStage | None:
    stages = stages_of(session, pipeline_id)
    return next((s for s in stages if not s.is_won and not s.is_lost), stages[0] if stages else None)


# --------------------------------------------------------------------------------------------------------
# Writes (admin)
# --------------------------------------------------------------------------------------------------------
def _check_stage_flags(is_won: bool, is_lost: bool) -> None:
    if is_won and is_lost:
        raise AppError("invalid_stage", "لا يمكن أن تكون المرحلة مكسوبة ومفقودة معاً", 422)


def _set_default(session: Session, pipeline: Pipeline) -> None:
    for other in session.scalars(select(Pipeline).where(Pipeline.id != pipeline.id, Pipeline.is_default)):
        other.is_default = False
    pipeline.is_default = True


def create_pipeline(session: Session, ctx: Ctx, data: PipelineCreateIn) -> Pipeline:
    order = (session.scalar(select(func.max(Pipeline.sort_order))) or 0) + 1
    pipeline = Pipeline(name=data.name, is_default=False, sort_order=order, created_by=ctx.user_id)
    pipeline.updated_by = ctx.user_id
    session.add(pipeline)
    session.flush()
    if data.is_default or not session.scalar(select(func.count(Pipeline.id)).where(Pipeline.is_default)):
        _set_default(session, pipeline)
    stages: list[StageIn] = list(data.stages) or [
        StageIn(name=n, probability=p, is_won=w, is_lost=lost) for n, p, w, lost in DEFAULT_STAGES
    ]
    for i, st in enumerate(stages):
        _check_stage_flags(st.is_won, st.is_lost)
        session.add(
            PipelineStage(
                pipeline_id=pipeline.id,
                name=st.name,
                sort_order=i,
                probability=st.probability,
                is_won=st.is_won,
                is_lost=st.is_lost,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
        )
    session.flush()
    audit.record_ctx(
        session,
        ctx,
        "pipeline.create",
        "pipeline",
        pipeline.id,
        None,
        {**audit.snapshot(pipeline, PIPELINE_FIELDS), "stages": [s.name for s in stages]},
    )
    return pipeline


def update_pipeline(session: Session, ctx: Ctx, pipeline_id: str, data: PipelinePatchIn) -> Pipeline:
    pipeline = get_or_404(session, Pipeline, pipeline_id, "خط المبيعات")
    before = audit.snapshot(pipeline, PIPELINE_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    if changes.get("name"):
        pipeline.name = changes["name"]
    if changes.get("sort_order") is not None:
        pipeline.sort_order = changes["sort_order"]
    if changes.get("is_default") is True:
        _set_default(session, pipeline)
    pipeline.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session,
        ctx,
        "pipeline.update",
        "pipeline",
        pipeline.id,
        before,
        audit.snapshot(pipeline, PIPELINE_FIELDS),
    )
    return pipeline


def delete_pipeline(session: Session, ctx: Ctx, pipeline_id: str) -> None:
    pipeline = get_or_404(session, Pipeline, pipeline_id, "خط المبيعات")
    deals = session.scalar(select(func.count(Deal.id)).where(Deal.pipeline_id == pipeline.id)) or 0
    if deals:
        raise conflict("has_deals", "لا يمكن حذف خط مبيعات يحتوي على صفقات", {"deals": deals})
    if session.scalar(select(func.count(Pipeline.id))) == 1:
        raise conflict("last_pipeline", "لا يمكن حذف آخر خط مبيعات")
    was_default = pipeline.is_default
    audit.record_ctx(
        session,
        ctx,
        "pipeline.delete",
        "pipeline",
        pipeline.id,
        audit.snapshot(pipeline, PIPELINE_FIELDS),
        None,
    )
    for stage in stages_of(session, pipeline.id):
        session.delete(stage)
    session.delete(pipeline)
    session.flush()
    if was_default:
        nxt = session.scalar(select(Pipeline).order_by(Pipeline.sort_order, Pipeline.created_at))
        if nxt is not None:
            nxt.is_default = True


def add_stage(session: Session, ctx: Ctx, pipeline_id: str, data: StageCreateIn) -> PipelineStage:
    pipeline = get_or_404(session, Pipeline, pipeline_id, "خط المبيعات")
    _check_stage_flags(data.is_won, data.is_lost)
    stages = stages_of(session, pipeline.id)
    if data.sort_order is None:
        closed = [i for i, s in enumerate(stages) if s.is_won or s.is_lost]
        position = closed[0] if closed and not (data.is_won or data.is_lost) else len(stages)
    else:
        position = max(0, min(data.sort_order, len(stages)))
    stage = PipelineStage(
        pipeline_id=pipeline.id,
        name=data.name,
        probability=data.probability,
        is_won=data.is_won,
        is_lost=data.is_lost,
        sort_order=position,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    stages.insert(position, stage)
    session.add(stage)
    for i, s in enumerate(stages):
        s.sort_order = i
    session.flush()
    audit.record_ctx(
        session,
        ctx,
        "stage.create",
        "pipeline",
        pipeline.id,
        None,
        {"stage_id": stage.id, **audit.snapshot(stage, STAGE_FIELDS)},
    )
    return stage


def _stage_in(session: Session, pipeline_id: str, stage_id: str) -> PipelineStage:
    stage = session.get(PipelineStage, stage_id)
    if stage is None or stage.pipeline_id != pipeline_id:
        raise AppError("not_found", "المرحلة غير موجودة", 404, {"id": stage_id})
    return stage


def update_stage(
    session: Session, ctx: Ctx, pipeline_id: str, stage_id: str, data: StagePatchIn
) -> PipelineStage:
    stage = _stage_in(session, pipeline_id, stage_id)
    before = audit.snapshot(stage, STAGE_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    for key in ("name", "probability", "is_won", "is_lost"):
        if changes.get(key) is not None:
            setattr(stage, key, changes[key])
    _check_stage_flags(stage.is_won, stage.is_lost)
    stage.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session,
        ctx,
        "stage.update",
        "pipeline",
        pipeline_id,
        {"stage_id": stage.id, **before},
        {"stage_id": stage.id, **audit.snapshot(stage, STAGE_FIELDS)},
    )
    return stage


def delete_stage(session: Session, ctx: Ctx, pipeline_id: str, stage_id: str) -> None:
    stage = _stage_in(session, pipeline_id, stage_id)
    deals = session.scalar(select(func.count(Deal.id)).where(Deal.stage_id == stage.id)) or 0
    if deals:
        raise conflict("has_deals", "لا يمكن حذف مرحلة تحتوي على صفقات", {"deals": deals})
    audit.record_ctx(
        session,
        ctx,
        "stage.delete",
        "pipeline",
        pipeline_id,
        {"stage_id": stage.id, **audit.snapshot(stage, STAGE_FIELDS)},
        None,
    )
    session.delete(stage)
    session.flush()
    for i, s in enumerate(stages_of(session, pipeline_id)):
        s.sort_order = i


def reorder_stages(session: Session, ctx: Ctx, pipeline_id: str, stage_ids: list[str]) -> list[PipelineStage]:
    get_or_404(session, Pipeline, pipeline_id, "خط المبيعات")
    stages = {s.id: s for s in stages_of(session, pipeline_id)}
    if len(stage_ids) != len(set(stage_ids)) or set(stage_ids) != set(stages):
        raise AppError(
            "invalid_order", "يجب إرسال كل مراحل الخط مرة واحدة", 422, {"expected": sorted(stages)}
        )
    before = [s.id for s in sorted(stages.values(), key=lambda s: s.sort_order)]
    for i, sid in enumerate(stage_ids):
        stages[sid].sort_order = i
        stages[sid].updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "stage.reorder", "pipeline", pipeline_id, {"order": before}, {"order": list(stage_ids)}
    )
    return [stages[sid] for sid in stage_ids]
