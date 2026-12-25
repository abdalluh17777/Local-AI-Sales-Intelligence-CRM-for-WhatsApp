"""Deals: CRUD, stage moves, won/lost (with the company lifecycle), Kanban board and weighted forecast."""

from __future__ import annotations

from collections import defaultdict
from datetime import date
from typing import Any

from dateutil.relativedelta import relativedelta
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import Ctx, PageParams
from app.core.errors import AppError
from app.core.normalize import like_escape, normalize_company_name
from app.core.time import now_utc, riyadh_today
from app.core.ws import hub
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.deals import Deal, Pipeline, PipelineStage
from app.models.identity import User
from app.models.timeline import Attachment, Note
from app.schemas.deals import (
    BoardOut,
    BoardStage,
    BoardTotals,
    DealCreateIn,
    DealOut,
    DealPatchIn,
    ForecastBucket,
    ForecastMonth,
    ForecastOut,
    StageOut,
)
from app.services import activities, audit, pipelines, tags
from app.services.common import apply_sort, get_or_404, paginate

DEAL_FIELDS = (
    "company_id",
    "primary_contact_id",
    "pipeline_id",
    "stage_id",
    "title",
    "plan",
    "value_sar",
    "probability",
    "expected_close_on",
    "lost_reason",
    "won_at",
    "lost_at",
    "owner_user_id",
)
SORTS = {
    "id": Deal.id,
    "created_at": Deal.created_at,
    "updated_at": Deal.updated_at,
    "value_sar": Deal.value_sar,
    "probability": Deal.probability,
    "expected_close_on": Deal.expected_close_on,
    "title": Deal.title,
}
OPEN_LIFECYCLES = {"lead", "contacted", "qualified"}
TITLE_PREFIX = "اشتراك معمار — "


def deal_status(deal: Deal) -> str:
    if deal.won_at is not None:
        return "won"
    if deal.lost_at is not None:
        return "lost"
    return "open"


def is_open(deal: Deal) -> bool:
    return deal.won_at is None and deal.lost_at is None


def weighted(deal: Deal) -> float:
    return round((deal.value_sar or 0.0) * (deal.probability or 0) / 100.0, 2)


# --------------------------------------------------------------------------------------------------------
# Output
# --------------------------------------------------------------------------------------------------------
def deals_out(session: Session, rows: list[Deal]) -> list[DealOut]:
    def names(col_id: Any, col_name: Any, ids: set[str]) -> dict[str, str]:
        if not ids:
            return {}
        return dict(session.execute(select(col_id, col_name).where(col_id.in_(ids))).all())

    companies = names(Company.id, Company.name, {d.company_id for d in rows})
    contacts = names(
        Contact.id, Contact.full_name, {d.primary_contact_id for d in rows if d.primary_contact_id}
    )
    stages = names(PipelineStage.id, PipelineStage.name, {d.stage_id for d in rows if d.stage_id})
    users = names(User.id, User.name, {d.owner_user_id for d in rows if d.owner_user_id})
    out = []
    for d in rows:
        item = DealOut.model_validate(d)
        item.company_name = companies.get(d.company_id)
        item.primary_contact_name = contacts.get(d.primary_contact_id) if d.primary_contact_id else None
        item.stage_name = stages.get(d.stage_id) if d.stage_id else None
        item.owner_name = users.get(d.owner_user_id) if d.owner_user_id else None
        item.status = deal_status(d)  # type: ignore[assignment]
        item.weighted_value_sar = weighted(d)
        out.append(item)
    return out


def to_out(session: Session, deal: Deal) -> DealOut:
    return deals_out(session, [deal])[0]


# --------------------------------------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------------------------------------
def plan_value(session: Session, plan: str | None, trial_base_plan: str = "basic") -> float | None:
    """Annual price for basic/professional; trial = 3 x the monthly equivalent of ``trial_base_plan``."""

    if not plan:
        return None
    if plan == "trial":
        base = pipelines.product_for(session, trial_base_plan or "basic")
        return round(3 * base.monthly_sar, 2) if base and base.monthly_sar else None
    product = pipelines.product_for(session, plan)
    return product.annual_sar if product and product.annual_sar else None


def _check_contact(session: Session, company_id: str, contact_id: str | None) -> None:
    if not contact_id:
        return
    contact = session.get(Contact, contact_id)
    if contact is None:
        raise AppError("invalid_contact", "جهة الاتصال غير موجودة", 422, {"primary_contact_id": contact_id})
    if contact.company_id != company_id:
        raise AppError(
            "contact_company_mismatch",
            "جهة الاتصال لا تتبع شركة الصفقة",
            422,
            {"primary_contact_id": contact_id},
        )


def _check_owner(session: Session, owner_user_id: str | None) -> None:
    if owner_user_id and session.get(User, owner_user_id) is None:
        raise AppError("invalid_owner", "المستخدم المسؤول غير موجود", 422, {"owner_user_id": owner_user_id})


def _resolve_stage(
    session: Session, pipeline_id: str | None, stage_id: str | None
) -> tuple[Pipeline, PipelineStage]:
    if stage_id:
        stage = session.get(PipelineStage, stage_id)
        if stage is None:
            raise AppError("invalid_stage", "المرحلة غير موجودة", 422, {"stage_id": stage_id})
        if pipeline_id and stage.pipeline_id != pipeline_id:
            raise AppError("stage_pipeline_mismatch", "المرحلة لا تتبع خط المبيعات المحدد", 422)
        pipeline = session.get(Pipeline, stage.pipeline_id)
        assert pipeline is not None
        return pipeline, stage
    if pipeline_id:
        pipeline = session.get(Pipeline, pipeline_id)
        if pipeline is None:
            raise AppError("invalid_pipeline", "خط المبيعات غير موجود", 422, {"pipeline_id": pipeline_id})
    else:
        pipeline = pipelines.default_pipeline(session)
    stage = pipelines.first_open_stage(session, pipeline.id)
    if stage is None:
        raise AppError("pipeline_without_stages", "خط المبيعات لا يحتوي على مراحل", 422)
    return pipeline, stage


def _set_lifecycle(session: Session, ctx: Ctx | None, company: Company, stage: str, action: str) -> None:
    if company.lifecycle_stage == stage:
        return
    before = {"lifecycle_stage": company.lifecycle_stage}
    company.lifecycle_stage = stage
    if ctx:
        company.updated_by = ctx.user_id
    audit.record_change(session, ctx, action, "company", company.id, before, {"lifecycle_stage": stage})
    hub.publish_after_commit(session, "company.updated", {"id": company.id})


def _publish(session: Session, event: str, deal: Deal) -> None:
    hub.publish_after_commit(session, event, {"id": deal.id, "company_id": deal.company_id})


# --------------------------------------------------------------------------------------------------------
# CRUD
# --------------------------------------------------------------------------------------------------------
def create_deal(session: Session, ctx: Ctx, data: DealCreateIn) -> Deal:
    company = session.get(Company, data.company_id)
    if company is None:
        raise AppError("invalid_company", "الشركة غير موجودة", 422, {"company_id": data.company_id})
    _check_contact(session, company.id, data.primary_contact_id)
    owner = data.owner_user_id or ctx.user_id
    _check_owner(session, owner)
    pipeline, stage = _resolve_stage(session, data.pipeline_id, data.stage_id)
    plan = data.plan.value if data.plan else None
    value = data.value_sar if data.value_sar is not None else plan_value(session, plan, data.trial_base_plan)
    title = (data.title or "").strip() or f"{TITLE_PREFIX}{company.name}"
    deal = Deal(
        company_id=company.id,
        primary_contact_id=data.primary_contact_id,
        pipeline_id=pipeline.id,
        stage_id=stage.id,
        title=title[:300],
        plan=plan,
        value_sar=value,
        probability=data.probability if data.probability is not None else stage.probability,
        expected_close_on=data.expected_close_on,
        owner_user_id=owner,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    if stage.is_won:
        deal.won_at = now_utc()
    elif stage.is_lost:
        deal.lost_at = now_utc()
    session.add(deal)
    session.flush()
    audit.record_ctx(session, ctx, "deal.create", "deal", deal.id, None, audit.snapshot(deal, DEAL_FIELDS))
    activities.log(
        session,
        kind="stage_change",
        actor_user_id=ctx.user_id,
        company_id=company.id,
        contact_id=deal.primary_contact_id,
        deal_id=deal.id,
        summary=f"صفقة جديدة في مرحلة «{stage.name}»",
        payload={"to_stage_id": stage.id, "to_stage": stage.name, "created": True},
        ref_table="deals",
        ref_id=deal.id,
    )
    if company.lifecycle_stage in OPEN_LIFECYCLES and is_open(deal):
        _set_lifecycle(session, ctx, company, "opportunity", "company.lifecycle")
    elif stage.is_won:
        _set_lifecycle(session, ctx, company, "customer", "company.lifecycle")
    _publish(session, "deal.created", deal)
    return deal


def update_deal(session: Session, ctx: Ctx, deal_id: str, data: DealPatchIn) -> Deal:
    deal = get_or_404(session, Deal, deal_id, "الصفقة")
    before = audit.snapshot(deal, DEAL_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    if "primary_contact_id" in changes:
        _check_contact(session, deal.company_id, changes["primary_contact_id"])
        deal.primary_contact_id = changes["primary_contact_id"]
    if "owner_user_id" in changes:
        _check_owner(session, changes["owner_user_id"])
        deal.owner_user_id = changes["owner_user_id"]
    if changes.get("title") is not None:
        deal.title = changes["title"].strip() or deal.title
    if "plan" in changes:
        deal.plan = str(changes["plan"]) if changes["plan"] else None
    if changes.get("value_sar") is not None:
        deal.value_sar = changes["value_sar"]
    elif "plan" in changes or "value_sar" in changes:
        # a new plan without a value, or the value cleared: take it from the product catalogue
        deal.value_sar = plan_value(session, deal.plan, data.trial_base_plan)
    if "probability" in changes:
        if changes["probability"] is None:
            stage = session.get(PipelineStage, deal.stage_id) if deal.stage_id else None
            deal.probability = stage.probability if stage else None
        else:
            deal.probability = changes["probability"]
    if "expected_close_on" in changes:
        deal.expected_close_on = changes["expected_close_on"]
    if "lost_reason" in changes:
        deal.lost_reason = changes["lost_reason"]
    deal.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "deal.update", "deal", deal.id, before, audit.snapshot(deal, DEAL_FIELDS)
    )
    _publish(session, "deal.updated", deal)
    return deal


def delete_deal(session: Session, ctx: Ctx, deal_id: str) -> None:
    deal = get_or_404(session, Deal, deal_id, "الصفقة")
    audit.record_ctx(session, ctx, "deal.delete", "deal", deal.id, audit.snapshot(deal, DEAL_FIELDS), None)
    from app.services import attachments as attachments_service

    for att in session.scalars(
        select(Attachment).where(Attachment.entity_type == "deal", Attachment.entity_id == deal.id)
    ):
        attachments_service.remove_file(att)
        session.delete(att)
    session.execute(delete(Note).where(Note.entity_type == "deal", Note.entity_id == deal.id))
    tags.remove_entity(session, "deal", deal.id)
    session.delete(deal)
    _publish(session, "deal.deleted", deal)


# --------------------------------------------------------------------------------------------------------
# Stage moves
# --------------------------------------------------------------------------------------------------------
def _stage_activity(
    session: Session, ctx: Ctx, deal: Deal, old: PipelineStage | None, new: PipelineStage, extra: str = ""
) -> None:
    summary = f"نقل الصفقة من «{old.name if old else '—'}» إلى «{new.name}»{extra}"
    activities.log(
        session,
        kind="stage_change",
        actor_user_id=ctx.user_id,
        company_id=deal.company_id,
        contact_id=deal.primary_contact_id,
        deal_id=deal.id,
        summary=summary,
        payload={
            "from_stage_id": old.id if old else None,
            "from_stage": old.name if old else None,
            "to_stage_id": new.id,
            "to_stage": new.name,
        },
        ref_table="deals",
        ref_id=deal.id,
    )


def _open_deals_left(session: Session, company_id: str, exclude_id: str) -> int:
    return int(
        session.scalar(
            select(func.count(Deal.id)).where(
                Deal.company_id == company_id,
                Deal.id != exclude_id,
                Deal.won_at.is_(None),
                Deal.lost_at.is_(None),
            )
        )
        or 0
    )


def _won_deals(session: Session, company_id: str, exclude_id: str) -> int:
    return int(
        session.scalar(
            select(func.count(Deal.id)).where(
                Deal.company_id == company_id, Deal.id != exclude_id, Deal.won_at.is_not(None)
            )
        )
        or 0
    )


def _apply_won(session: Session, ctx: Ctx, deal: Deal, stage: PipelineStage | None) -> None:
    old = session.get(PipelineStage, deal.stage_id) if deal.stage_id else None
    if stage is not None:
        deal.stage_id = stage.id
        deal.pipeline_id = stage.pipeline_id
    deal.won_at = now_utc()
    deal.lost_at = None
    deal.lost_reason = None
    deal.probability = 100
    if stage is not None:
        _stage_activity(session, ctx, deal, old, stage, " (مكسوبة)")
    company = session.get(Company, deal.company_id)
    if company is not None:
        _set_lifecycle(session, ctx, company, "customer", "company.lifecycle")
    _emit(session, "deal.won", deal)


def _apply_lost(
    session: Session, ctx: Ctx, deal: Deal, stage: PipelineStage | None, reason: str | None
) -> None:
    old = session.get(PipelineStage, deal.stage_id) if deal.stage_id else None
    if stage is not None:
        deal.stage_id = stage.id
        deal.pipeline_id = stage.pipeline_id
    deal.lost_at = now_utc()
    deal.won_at = None
    deal.lost_reason = reason
    deal.probability = 0
    if stage is not None:
        _stage_activity(session, ctx, deal, old, stage, f" (مفقودة: {reason})" if reason else " (مفقودة)")
    company = session.get(Company, deal.company_id)
    if (
        company is not None
        and not _open_deals_left(session, company.id, deal.id)
        and not _won_deals(session, company.id, deal.id)
        and company.lifecycle_stage not in ("customer", "excluded")
    ):
        _set_lifecycle(session, ctx, company, "lost", "company.lifecycle")
    _emit(session, "deal.lost", deal)


def _emit(session: Session, event: str, deal: Deal) -> None:
    from app.integrations.events import deal_payload, emit

    emit(session, event, deal_payload(session, deal))


def move(
    session: Session,
    ctx: Ctx,
    deal_id: str,
    stage_id: str,
    probability: int | None = None,
    lost_reason: str | None = None,
) -> Deal:
    deal = get_or_404(session, Deal, deal_id, "الصفقة")
    stage = session.get(PipelineStage, stage_id)
    if stage is None:
        raise AppError("invalid_stage", "المرحلة غير موجودة", 422, {"stage_id": stage_id})
    before = audit.snapshot(deal, DEAL_FIELDS)
    old = session.get(PipelineStage, deal.stage_id) if deal.stage_id else None
    if stage.is_won:
        _apply_won(session, ctx, deal, stage)
    elif stage.is_lost:
        _apply_lost(session, ctx, deal, stage, (lost_reason or "").strip() or deal.lost_reason)
    else:
        deal.stage_id = stage.id
        deal.pipeline_id = stage.pipeline_id
        deal.won_at = None
        deal.lost_at = None
        deal.probability = probability if probability is not None else stage.probability
        if old is None or old.id != stage.id:
            _stage_activity(session, ctx, deal, old, stage)
        company = session.get(Company, deal.company_id)
        if company is not None and company.lifecycle_stage in OPEN_LIFECYCLES | {"lost"}:
            _set_lifecycle(session, ctx, company, "opportunity", "company.lifecycle")
    deal.updated_by = ctx.user_id
    session.flush()
    audit.record_change(session, ctx, "deal.move", "deal", deal.id, before, audit.snapshot(deal, DEAL_FIELDS))
    _publish(session, "deal.updated", deal)
    return deal


def mark_won(session: Session, ctx: Ctx, deal_id: str) -> Deal:
    deal = get_or_404(session, Deal, deal_id, "الصفقة")
    before = audit.snapshot(deal, DEAL_FIELDS)
    pipeline_id = deal.pipeline_id or pipelines.default_pipeline(session).id
    _apply_won(session, ctx, deal, pipelines.won_stage(session, pipeline_id))
    deal.updated_by = ctx.user_id
    session.flush()
    audit.record_change(session, ctx, "deal.won", "deal", deal.id, before, audit.snapshot(deal, DEAL_FIELDS))
    _publish(session, "deal.won", deal)
    return deal


def mark_lost(session: Session, ctx: Ctx, deal_id: str, reason: str) -> Deal:
    deal = get_or_404(session, Deal, deal_id, "الصفقة")
    before = audit.snapshot(deal, DEAL_FIELDS)
    pipeline_id = deal.pipeline_id or pipelines.default_pipeline(session).id
    _apply_lost(session, ctx, deal, pipelines.lost_stage(session, pipeline_id), reason)
    deal.updated_by = ctx.user_id
    session.flush()
    audit.record_change(session, ctx, "deal.lost", "deal", deal.id, before, audit.snapshot(deal, DEAL_FIELDS))
    _publish(session, "deal.lost", deal)
    return deal


# --------------------------------------------------------------------------------------------------------
# Listing, board, forecast
# --------------------------------------------------------------------------------------------------------
def _filtered(
    *,
    company_id: str | None = None,
    owner_user_id: str | None = None,
    stage_id: list[str] | None = None,
    plan: list[str] | None = None,
    status: str | None = None,
    q: str | None = None,
    pipeline_id: str | None = None,
) -> Any:
    stmt = select(Deal)
    if company_id:
        stmt = stmt.where(Deal.company_id == company_id)
    if owner_user_id:
        stmt = stmt.where(Deal.owner_user_id == owner_user_id)
    if stage_id:
        stmt = stmt.where(Deal.stage_id.in_(stage_id))
    if plan:
        stmt = stmt.where(Deal.plan.in_(plan))
    if pipeline_id:
        stmt = stmt.where(Deal.pipeline_id == pipeline_id)
    if status == "open":
        stmt = stmt.where(Deal.won_at.is_(None), Deal.lost_at.is_(None))
    elif status == "won":
        stmt = stmt.where(Deal.won_at.is_not(None))
    elif status == "lost":
        stmt = stmt.where(Deal.lost_at.is_not(None))
    elif status:
        raise AppError("invalid_status", "حالة غير مدعومة", 422, {"allowed": ["open", "won", "lost"]})
    if q:
        pattern = "%" + like_escape(normalize_company_name(q)) + "%"
        raw = "%" + like_escape(q.strip()) + "%"
        companies = select(Company.id).where(Company.name_normalized.like(pattern, escape="\\"))
        stmt = stmt.where(or_(Deal.title.like(raw, escape="\\"), Deal.company_id.in_(companies)))
    return stmt


def list_deals(session: Session, paging: PageParams, **filters: Any) -> tuple[list[DealOut], int]:
    stmt = apply_sort(_filtered(**filters), paging.sort, SORTS, "-updated_at")
    rows, total = paginate(session, stmt, paging.page, paging.page_size)
    return deals_out(session, rows), total


def board(session: Session, pipeline_id: str | None, **filters: Any) -> BoardOut:
    pipeline = (
        get_or_404(session, Pipeline, pipeline_id, "خط المبيعات")
        if pipeline_id
        else pipelines.default_pipeline(session)
    )
    stage_rows = pipelines.stages_of(session, pipeline.id)
    deals = list(
        session.scalars(
            _filtered(pipeline_id=pipeline.id, **filters).order_by(Deal.updated_at.desc(), Deal.id)
        )
    )
    outs = {d.id: o for d, o in zip(deals, deals_out(session, deals), strict=True)}
    by_stage: dict[str, list[Deal]] = defaultdict(list)
    for d in deals:
        by_stage[d.stage_id or ""].append(d)
    columns = []
    for st in stage_rows:
        items = by_stage.get(st.id, [])
        columns.append(
            BoardStage(
                stage=StageOut.model_validate(st),
                deals=[outs[d.id] for d in items],
                count=len(items),
                total_value_sar=round(sum(d.value_sar or 0 for d in items), 2),
                weighted_value_sar=round(sum(weighted(d) for d in items), 2),
            )
        )
    open_deals = [d for d in deals if is_open(d)]
    totals = BoardTotals(
        count=len(deals),
        open_count=len(open_deals),
        open_value_sar=round(sum(d.value_sar or 0 for d in open_deals), 2),
        weighted_value_sar=round(sum(weighted(d) for d in open_deals), 2),
    )
    return BoardOut(pipeline=pipelines.to_out(session, pipeline), stages=columns, totals=totals)


def forecast(session: Session, months: int = 3, today: date | None = None, **filters: Any) -> ForecastOut:
    """Weighted value (value x probability) of open deals by expected close month (Asia/Riyadh months)."""

    today = today or riyadh_today()
    start = today.replace(day=1)
    keys = [(start + relativedelta(months=i)).strftime("%Y-%m") for i in range(months)]
    end = start + relativedelta(months=months)
    buckets = {k: [0, 0.0, 0.0] for k in keys}
    overdue = [0, 0.0, 0.0]
    unscheduled = [0, 0.0, 0.0]
    for d in session.scalars(_filtered(status="open", **filters)):
        target: list[Any] | None
        if d.expected_close_on is None:
            target = unscheduled
        elif d.expected_close_on < start:
            target = overdue
        elif d.expected_close_on >= end:
            target = None
        else:
            target = buckets[d.expected_close_on.strftime("%Y-%m")]
        if target is None:
            continue
        target[0] += 1
        target[1] += d.value_sar or 0.0
        target[2] += weighted(d)

    def bucket(values: list[Any]) -> ForecastBucket:
        return ForecastBucket(
            count=values[0], value_sar=round(values[1], 2), weighted_sar=round(values[2], 2)
        )

    month_rows = [
        ForecastMonth(month=k, count=v[0], value_sar=round(v[1], 2), weighted_sar=round(v[2], 2))
        for k, v in buckets.items()
    ]
    total = [
        sum(m.count for m in month_rows),
        sum(m.value_sar for m in month_rows),
        sum(m.weighted_sar for m in month_rows),
    ]
    return ForecastOut(
        months=month_rows, total=bucket(total), overdue=bucket(overdue), unscheduled=bucket(unscheduled)
    )
