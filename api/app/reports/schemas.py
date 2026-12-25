"""Pydantic output models for ``/api/reports/*`` (the OpenAPI document feeds the web client).

Conventions: ``*_rate`` fields are fractions 0..1 rounded to 4 decimals (like the campaign results);
``conversion_pct`` / ``overall_pct`` are percentages 0..100 rounded to 1 decimal; money is SAR; ``None`` means
"no denominator" (nothing sent, nothing measured), never zero.
"""

from __future__ import annotations

from datetime import date, datetime

from pydantic import BaseModel, Field

from app.schemas.deals import ForecastOut


class PeriodOut(BaseModel):
    from_date: date = Field(description="first day (Asia/Riyadh), inclusive")
    to_date: date = Field(description="last day (Asia/Riyadh), inclusive")
    days: int
    timezone: str = "Asia/Riyadh"


class FiltersOut(BaseModel):
    account_id: str | None = None
    campaign_id: str | None = None
    owner_user_id: str | None = None


# --------------------------------------------------------------------------------------------------------
# Overview
# --------------------------------------------------------------------------------------------------------
class CountValue(BaseModel):
    count: int
    value_sar: float


class SuggestionCounts(BaseModel):
    accepted: int = 0
    edited: int = 0
    rejected: int = 0
    pending: int = 0
    acceptance_rate: float | None = Field(default=None, description="(accepted + edited) / decided, 0..1")


class IntentCount(BaseModel):
    intent: str
    label_ar: str
    count: int


class OverviewOut(BaseModel):
    period: PeriodOut
    filters: FiltersOut
    companies_total: int = Field(description="active (non-archived) companies, now")
    contacted_companies: int = Field(description="companies with >= 1 outbound message in the period")
    replied_companies: int = Field(description="contacted companies that wrote back after that first contact")
    reply_rate: float | None
    avg_first_reply_minutes: float | None
    conversations_open: int = Field(description="new / awaiting_reply / replied / engaged, now")
    deals_open: int
    deals_open_value_sar: float
    deals_won: CountValue = Field(description="won in the period")
    campaigns_running: int
    messages_sent: int
    messages_received: int
    opt_outs: int = Field(description="contacts that opted out in the period")
    ai_suggestions: SuggestionCounts
    top_intents: list[IntentCount] = Field(
        description="latest intent of conversations with an inbound message in the period (top 5)"
    )


# --------------------------------------------------------------------------------------------------------
# Funnel
# --------------------------------------------------------------------------------------------------------
class FunnelRow(BaseModel):
    key: str | None
    label: str
    targeted: int
    sent: int
    delivered: int
    read: int
    replied: int
    interested: int
    demo: int
    quote: int
    won: int
    lost: int
    conversion_pct: dict[str, float | None] = Field(
        description="step -> 100 * step / previous step (sent/targeted, delivered/sent, ... won/quote)"
    )
    overall_pct: float | None = Field(description="100 * won / sent")


class FunnelOut(BaseModel):
    period: PeriodOut
    filters: FiltersOut
    group_by: str
    unit: str = Field(description="company (audit_class/city/owner) or recipient (campaign/variant)")
    steps: list[str]
    rows: list[FunnelRow]
    total: FunnelRow


# --------------------------------------------------------------------------------------------------------
# Reply heatmap
# --------------------------------------------------------------------------------------------------------
class HeatCell(BaseModel):
    weekday: int = Field(description="0 = Sunday ... 6 = Saturday (Asia/Riyadh)")
    weekday_ar: str
    hour: int
    rate: float
    n: int = Field(description="outbound attempts sent in this slot")
    replies: int


class HeatmapOut(BaseModel):
    period: PeriodOut
    filters: FiltersOut
    weekdays_ar: list[str]
    sent: list[list[int]] = Field(description="7 x 24: outbound attempts sent in the slot (Riyadh time)")
    replies: list[list[int]] = Field(description="7 x 24: of those, answered before our next attempt")
    reply_rate: list[list[float | None]] = Field(description="7 x 24, None where nothing was sent")
    best_hours: list[HeatCell]
    min_n: int
    total_sent: int
    total_replies: int
    reply_rate_total: float | None


# --------------------------------------------------------------------------------------------------------
# Campaigns and templates
# --------------------------------------------------------------------------------------------------------
class VariantStats(BaseModel):
    variant_id: str | None
    label: str
    sent: int
    replied: int
    opted_out: int
    reply_rate: float | None


class CampaignRow(BaseModel):
    id: str
    name: str
    status: str
    template_id: str | None
    template_name: str | None
    created_at: datetime
    launched_at: datetime | None
    recipients: int = Field(description="recipients not excluded")
    counts: dict[str, int] = Field(description="recipients by status (every status, excluded included)")
    sent: int
    delivered: int
    read: int
    replied: int
    opted_out: int
    failed: int
    reply_rate: float | None
    opt_out_rate: float | None
    best_variant: VariantStats | None = Field(
        description="highest reply rate among the variants with >= 5 sends"
    )
    variants: list[VariantStats]
    avg_first_reply_minutes: float | None


class CampaignsOut(BaseModel):
    period: PeriodOut
    filters: FiltersOut
    campaigns: list[CampaignRow]


class TemplateVariantRow(BaseModel):
    variant_id: str | None
    label: str
    sent: int
    replied: int
    reply_rate: float | None
    opted_out: int
    last_used_at: datetime | None


class TemplateRow(BaseModel):
    template_id: str
    name: str
    purpose: str
    is_active: bool
    sent: int
    replied: int
    reply_rate: float | None
    opted_out: int
    last_used_at: datetime | None
    variants: list[TemplateVariantRow]


class TemplatesOut(BaseModel):
    period: PeriodOut
    filters: FiltersOut
    templates: list[TemplateRow]


# --------------------------------------------------------------------------------------------------------
# Activity
# --------------------------------------------------------------------------------------------------------
class ActivityRow(BaseModel):
    key: str | None
    label: str
    user_id: str | None = None
    user_name: str | None = None
    started_at: datetime | None = None
    ended_at: datetime | None = None
    messages_sent: int = 0
    replies_handled: int = 0
    tasks_completed: int = 0
    calls_logged: int = 0
    activities_total: int = 0
    suggestions_accepted: int = 0
    suggestions_edited: int = 0
    suggestions_rejected: int = 0
    shift_hours: float = 0.0


class ActivityOut(BaseModel):
    period: PeriodOut
    filters: FiltersOut
    group_by: str
    rows: list[ActivityRow]
    total: ActivityRow


# --------------------------------------------------------------------------------------------------------
# Pipeline
# --------------------------------------------------------------------------------------------------------
class StageRow(BaseModel):
    stage_id: str
    name: str
    sort_order: int
    probability: int
    is_won: bool
    is_lost: bool
    count: int = Field(description="open stages: open deals now; won/lost stages: won/lost in the period")
    value_sar: float
    weighted_sar: float


class MonthRow(BaseModel):
    month: str = Field(description="YYYY-MM (Asia/Riyadh)")
    won_count: int
    won_value_sar: float
    lost_count: int
    lost_value_sar: float


class LostReason(BaseModel):
    reason: str
    count: int
    value_sar: float


class PipelineOut(BaseModel):
    period: PeriodOut
    filters: FiltersOut
    pipeline_id: str | None
    pipeline_name: str | None
    stages: list[StageRow]
    open: CountValue = Field(description="open deals now (every pipeline)")
    open_weighted_sar: float
    won: CountValue = Field(description="won in the period")
    lost: CountValue = Field(description="lost in the period")
    win_rate: float | None = Field(description="won / (won + lost) in the period")
    by_month: list[MonthRow] = Field(description="the six months ending with the period's last month")
    lost_reasons: list[LostReason] = Field(description="top 10 reasons of deals lost in the period")
    avg_days_to_win: float | None = Field(description="created -> won, deals won in the period")
    forecast: ForecastOut


# --------------------------------------------------------------------------------------------------------
# Response times
# --------------------------------------------------------------------------------------------------------
class Bucket(BaseModel):
    key: str
    label_ar: str
    count: int


class Distribution(BaseModel):
    count: int = Field(description="measured pairs")
    unanswered: int = Field(description="no answer yet")
    avg_minutes: float | None
    median_minutes: float | None
    buckets: list[Bucket]


class ResponseTimesOut(BaseModel):
    period: PeriodOut
    filters: FiltersOut
    first_reply: Distribution = Field(description="customer: first outbound of a conversation -> first reply")
    operator_reply: Distribution = Field(description="operator: customer turn -> first manual answer")
