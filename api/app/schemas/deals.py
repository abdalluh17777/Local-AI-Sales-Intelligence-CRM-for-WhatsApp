"""Pipelines, stages, deals, products and quotes."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, Field

from app.models.enums import DealPlan
from app.schemas.common import ORMModel


def _required_text(value: str) -> str:
    value = " ".join((value or "").split())
    if not value:
        raise ValueError("هذا الحقل مطلوب")
    return value


Name = Annotated[str, Field(max_length=200), AfterValidator(_required_text)]
Probability = Annotated[int, Field(ge=0, le=100)]


# --------------------------------------------------------------------------------------------------------
# Pipelines and stages
# --------------------------------------------------------------------------------------------------------
class StageIn(BaseModel):
    name: Name
    probability: Probability = 0
    is_won: bool = False
    is_lost: bool = False


class StageCreateIn(StageIn):
    sort_order: int | None = Field(default=None, description="position (0-based); default = before won/lost")


class StagePatchIn(BaseModel):
    name: Name | None = None
    probability: Probability | None = None
    is_won: bool | None = None
    is_lost: bool | None = None


class StageReorderIn(BaseModel):
    stage_ids: list[str] = Field(min_length=1, max_length=100)


class StageOut(ORMModel):
    id: str
    pipeline_id: str
    name: str
    sort_order: int
    probability: int
    is_won: bool
    is_lost: bool


class PipelineCreateIn(BaseModel):
    name: Name
    is_default: bool = False
    stages: list[StageIn] = Field(default_factory=list, max_length=50)


class PipelinePatchIn(BaseModel):
    name: Name | None = None
    is_default: bool | None = None
    sort_order: int | None = None


class PipelineOut(ORMModel):
    id: str
    name: str
    is_default: bool
    sort_order: int
    stages: list[StageOut] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class ProductOut(ORMModel):
    id: str
    plan: str
    name: str
    monthly_sar: float | None = Field(description="monthly equivalent of the annual subscription")
    annual_sar: float | None
    limits_json: dict[str, Any] | None
    is_active: bool


# --------------------------------------------------------------------------------------------------------
# Deals
# --------------------------------------------------------------------------------------------------------
TrialBase = Literal["basic", "professional"]


class DealCreateIn(BaseModel):
    company_id: str
    primary_contact_id: str | None = None
    pipeline_id: str | None = None
    stage_id: str | None = None
    title: Annotated[str, Field(max_length=300)] | None = None
    plan: DealPlan | None = None
    value_sar: float | None = Field(default=None, ge=0)
    probability: Probability | None = None
    expected_close_on: date | None = None
    owner_user_id: str | None = None
    trial_base_plan: TrialBase = Field(
        default="basic", description="plan whose monthly price is used for a trial (3 x monthly)"
    )


class DealPatchIn(BaseModel):
    primary_contact_id: str | None = None
    title: Annotated[str, Field(max_length=300)] | None = None
    plan: DealPlan | None = None
    value_sar: float | None = Field(default=None, ge=0)
    probability: Probability | None = None
    expected_close_on: date | None = None
    owner_user_id: str | None = None
    lost_reason: str | None = Field(default=None, max_length=2000)
    trial_base_plan: TrialBase = "basic"


class DealMoveIn(BaseModel):
    stage_id: str
    probability: Probability | None = None
    lost_reason: str | None = Field(default=None, max_length=2000)


class DealLostIn(BaseModel):
    lost_reason: Annotated[str, Field(max_length=2000), AfterValidator(_required_text)]


class DealOut(ORMModel):
    id: str
    company_id: str
    company_name: str | None = None
    primary_contact_id: str | None
    primary_contact_name: str | None = None
    pipeline_id: str | None
    stage_id: str | None
    stage_name: str | None = None
    title: str
    plan: str | None
    value_sar: float | None
    probability: int | None
    weighted_value_sar: float | None = None
    expected_close_on: date | None
    lost_reason: str | None
    won_at: datetime | None
    lost_at: datetime | None
    status: Literal["open", "won", "lost"] = "open"
    owner_user_id: str | None
    owner_name: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None
    updated_by: str | None


class BoardStage(BaseModel):
    stage: StageOut
    deals: list[DealOut]
    count: int
    total_value_sar: float
    weighted_value_sar: float


class BoardTotals(BaseModel):
    count: int
    open_count: int
    open_value_sar: float
    weighted_value_sar: float


class BoardOut(BaseModel):
    pipeline: PipelineOut
    stages: list[BoardStage]
    totals: BoardTotals


class ForecastMonth(BaseModel):
    month: str = Field(description="YYYY-MM (expected close month, Asia/Riyadh)")
    count: int
    value_sar: float
    weighted_sar: float


class ForecastBucket(BaseModel):
    count: int
    value_sar: float
    weighted_sar: float


class ForecastOut(BaseModel):
    months: list[ForecastMonth]
    total: ForecastBucket
    overdue: ForecastBucket = Field(description="open deals whose expected close month has passed")
    unscheduled: ForecastBucket = Field(description="open deals without expected_close_on")


# --------------------------------------------------------------------------------------------------------
# Quotes
# --------------------------------------------------------------------------------------------------------
QuoteStatusLit = Literal["draft", "sent", "accepted", "rejected", "expired"]


class QuoteItem(BaseModel):
    description: Annotated[str, Field(max_length=500), AfterValidator(_required_text)]
    qty: float = Field(default=1, gt=0, le=1_000_000)
    unit_price_sar: float = Field(ge=0, le=1_000_000_000)


class QuoteItemOut(QuoteItem):
    line_total_sar: float


class QuoteCreateIn(BaseModel):
    deal_id: str
    items: list[QuoteItem] = Field(
        default_factory=list, max_length=100, description="empty = one line from the deal plan/value"
    )
    vat_rate: float = Field(default=0.15, ge=0, le=1)
    prices_include_vat: bool = False
    notes: str | None = Field(default=None, max_length=5000)
    valid_days: int = Field(default=30, ge=1, le=365)


class QuotePatchIn(BaseModel):
    items: list[QuoteItem] | None = Field(default=None, min_length=1, max_length=100)
    vat_rate: float | None = Field(default=None, ge=0, le=1)
    prices_include_vat: bool | None = None
    notes: str | None = Field(default=None, max_length=5000)
    valid_days: int | None = Field(default=None, ge=1, le=365)


class QuoteStatusIn(BaseModel):
    status: QuoteStatusLit


class QuoteTotals(BaseModel):
    subtotal_sar: float = Field(description="sum of the lines as entered")
    net_sar: float = Field(description="amount before VAT")
    vat_rate: float
    vat_sar: float
    total_sar: float
    prices_include_vat: bool
    currency: str = "SAR"


class QuoteOut(BaseModel):
    id: str
    deal_id: str
    number: str
    status: QuoteStatusLit
    is_expired: bool
    items: list[QuoteItemOut]
    totals: QuoteTotals
    notes: str | None
    valid_days: int
    issued_on: date
    valid_until: date
    pdf_path: str | None
    pdf_attachment_id: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None
