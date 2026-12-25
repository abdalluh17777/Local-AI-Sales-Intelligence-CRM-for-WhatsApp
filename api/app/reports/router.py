"""``/api/reports/*`` (read-only, any signed-in user). ``?format=csv`` returns the same report as CSV.

Mounted by ``app/routers/reports.py`` (auto-discovered); see this package's README.md for the definitions.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response

from app.core.deps import DB, CurrentUser
from app.reports import csvout, service
from app.reports import schemas as s
from app.schemas.common import ERROR_RESPONSES

router = APIRouter(prefix="/reports", tags=["reports"], responses=ERROR_RESPONSES)

Format = Literal["json", "csv"]
CSV_RESPONSE: dict[int | str, dict[str, Any]] = {
    200: {"content": {"text/csv": {}}, "description": "JSON, or CSV (UTF-8 with BOM) with format=csv"}
}


FromQ = Annotated[
    date | None, Query(alias="from", description="first day, Asia/Riyadh (default: 30 days back)")
]
ToQ = Annotated[date | None, Query(alias="to", description="last day, inclusive (default: today)")]
AccountQ = Annotated[str | None, Query(description="WhatsApp account (messages, conversations)")]
CampaignQ = Annotated[str | None, Query(description="limit to one campaign")]
OwnerQ = Annotated[str | None, Query(description="company/deal owner (activity report: the operator)")]


def _filters(
    date_from: date | None,
    date_to: date | None,
    account_id: str | None,
    campaign_id: str | None,
    owner_user_id: str | None,
    range_key: str | None = None,
) -> service.Filters:
    return service.Filters(
        period=service.make_period(date_from, date_to, range_key),
        account_id=account_id or None,
        campaign_id=campaign_id or None,
        owner_user_id=owner_user_id or None,
    )


RangeQ = Annotated[
    Literal["7d", "30d", "90d"] | None,
    Query(description="the last 7/30/90 days up to `to` (ignored when `from` is given)"),
]


def report_filters(
    date_from: FromQ = None,
    date_to: ToQ = None,
    account_id: AccountQ = None,
    campaign_id: CampaignQ = None,
    owner_user_id: OwnerQ = None,
    range: RangeQ = None,
) -> service.Filters:
    return _filters(date_from, date_to, account_id, campaign_id, owner_user_id, range)


overview_filters = report_filters  # every report accepts ``range``; the name is kept for imports


ReportFilters = Annotated[service.Filters, Depends(report_filters)]
OverviewFilters = Annotated[service.Filters, Depends(overview_filters)]


@router.get("/overview", response_model=s.OverviewOut, responses=CSV_RESPONSE)
def get_overview(
    db: DB, user: CurrentUser, f: OverviewFilters, format: Format = "json"
) -> s.OverviewOut | Response:
    """KPIs: companies, contacts and replies, first-reply time, conversations, deals, campaigns, messages,
    opt-outs, AI suggestion decisions, top intents."""

    out = service.overview(db, f)
    if format == "csv":
        return csvout.csv_response("overview", f.period, *csvout.overview_table(out))
    return out


@router.get("/funnel", response_model=s.FunnelOut, responses=CSV_RESPONSE)
def get_funnel(
    db: DB,
    user: CurrentUser,
    f: ReportFilters,
    group_by: Literal["audit_class", "city", "campaign", "variant", "owner"] = "audit_class",
    format: Format = "json",
) -> s.FunnelOut | Response:
    """Targeted -> sent -> delivered -> read -> replied -> interested -> demo -> quote -> won (+ lost), each
    step counting what reached at least that step; conversion % between consecutive steps."""

    out = service.funnel(db, f, group_by)
    if format == "csv":
        return csvout.csv_response(f"funnel-{group_by}", f.period, *csvout.funnel_table(out))
    return out


@router.get("/reply-heatmap", response_model=s.HeatmapOut, responses=CSV_RESPONSE)
def get_reply_heatmap(
    db: DB,
    user: CurrentUser,
    f: ReportFilters,
    min_n: Annotated[int, Query(ge=1, le=1000, description="minimum sends for best_hours")] = 5,
    format: Format = "json",
) -> s.HeatmapOut | Response:
    """7 x 24 (weekday 0 = Sunday, Riyadh time): sends, sends answered, reply rate; the five best slots."""

    out = service.heatmap(db, f, min_n)
    if format == "csv":
        return csvout.csv_response("reply-heatmap", f.period, *csvout.heatmap_table(out))
    return out


@router.get("/campaigns", response_model=s.CampaignsOut, responses=CSV_RESPONSE)
def get_campaigns(
    db: DB, user: CurrentUser, f: ReportFilters, format: Format = "json"
) -> s.CampaignsOut | Response:
    """Campaign comparison: recipients by status, reply and opt-out rates, best variant, first-reply time."""

    out = service.campaigns(db, f)
    if format == "csv":
        return csvout.csv_response("campaigns", f.period, *csvout.campaigns_table(out))
    return out


@router.get("/templates", response_model=s.TemplatesOut, responses=CSV_RESPONSE)
def get_templates(
    db: DB, user: CurrentUser, f: ReportFilters, format: Format = "json"
) -> s.TemplatesOut | Response:
    """Per template and variant: sent, replied, reply rate, opted out (period); last use (all time)."""

    out = service.templates(db, f)
    if format == "csv":
        return csvout.csv_response("templates", f.period, *csvout.templates_table(out))
    return out


@router.get("/activity", response_model=s.ActivityOut, responses=CSV_RESPONSE)
def get_activity(
    db: DB,
    user: CurrentUser,
    f: ReportFilters,
    group_by: Literal["user", "shift", "day"] = "user",
    format: Format = "json",
) -> s.ActivityOut | Response:
    """Operator activity: manual messages, replies handled, tasks, calls, activities, AI decisions and
    shift hours."""

    out = service.activity(db, f, group_by)
    if format == "csv":
        return csvout.csv_response(f"activity-{group_by}", f.period, *csvout.activity_table(out))
    return out


@router.get("/pipeline", response_model=s.PipelineOut, responses=CSV_RESPONSE)
def get_pipeline(
    db: DB,
    user: CurrentUser,
    f: ReportFilters,
    pipeline_id: str | None = None,
    format: Format = "json",
) -> s.PipelineOut | Response:
    """Deals by stage (count, value, weighted), won/lost by month (6), lost reasons, days to win, forecast."""

    out = service.pipeline(db, f, pipeline_id)
    if format == "csv":
        return csvout.csv_response("pipeline", f.period, *csvout.pipeline_table(out))
    return out


@router.get("/response-times", response_model=s.ResponseTimesOut, responses=CSV_RESPONSE)
def get_response_times(
    db: DB, user: CurrentUser, f: ReportFilters, format: Format = "json"
) -> s.ResponseTimesOut | Response:
    """Distributions (< 1 h, 1-4 h, 4-24 h, 1-3 d, > 3 d) of the customers' first reply and of the
    operators' answer to inbound messages."""

    out = service.response_times(db, f)
    if format == "csv":
        return csvout.csv_response("response-times", f.period, *csvout.response_times_table(out))
    return out
