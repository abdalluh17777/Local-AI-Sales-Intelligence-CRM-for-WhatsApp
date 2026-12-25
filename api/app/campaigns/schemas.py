"""Pydantic I/O for templates, campaigns, sequences and enrollments."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from app.models.enums import ApprovalMode, AuditClass, PersonalizationMode, TemplatePurpose
from app.schemas.crm import RequiredName
from app.schemas.settings import BusinessHours

Body = Field(min_length=1, max_length=4096)


# --------------------------------------------------------------------------------------------------------
# Templates
# --------------------------------------------------------------------------------------------------------
class VariantIn(BaseModel):
    label: str | None = Field(default=None, max_length=10)
    body: str = Body
    weight: int = Field(default=1, ge=0, le=100)


class VariantPatchIn(BaseModel):
    label: str | None = Field(default=None, max_length=10)
    body: str | None = Field(default=None, min_length=1, max_length=4096)
    weight: int | None = Field(default=None, ge=0, le=100)


class VariantStats(BaseModel):
    sent: int = 0
    replied: int = 0
    reply_rate: float | None = None


class VariantOut(BaseModel):
    id: str
    template_id: str
    label: str
    body: str
    weight: int
    placeholders: list[str]
    has_link: bool
    stats: VariantStats
    created_at: datetime
    updated_at: datetime


class TemplateCreateIn(BaseModel):
    name: RequiredName
    body: str = Body
    channel: str = Field(default="whatsapp", max_length=20)
    purpose: TemplatePurpose = TemplatePurpose.opening
    audience_class: AuditClass | None = None
    variables_json: list[Any] | None = None
    requires_ai_hook: bool = False
    is_active: bool = True
    variants: list[VariantIn] = Field(default_factory=list, max_length=10)


class TemplatePatchIn(BaseModel):
    name: RequiredName | None = None
    body: str | None = Field(default=None, min_length=1, max_length=4096)
    channel: str | None = Field(default=None, max_length=20)
    purpose: TemplatePurpose | None = None
    audience_class: AuditClass | None = None
    variables_json: list[Any] | None = None
    requires_ai_hook: bool | None = None
    is_active: bool | None = None


class TemplateOut(BaseModel):
    id: str
    name: str
    channel: str
    purpose: str
    audience_class: str | None
    body: str
    variables_json: list[Any] | None
    requires_ai_hook: bool
    is_active: bool
    sent_count: int
    replied_count: int
    reply_rate: float | None
    performance: dict[str, Any]
    placeholders: list[str]
    variables: list[str]
    has_link: bool
    variants: list[VariantOut]
    created_at: datetime
    updated_at: datetime


class TemplatePage(BaseModel):
    items: list[TemplateOut]
    total: int
    page: int
    page_size: int


class PreviewIn(BaseModel):
    company_id: str
    contact_id: str | None = None
    seed: str | int | None = None
    ai_hook: str | None = Field(default=None, max_length=1000)
    variant_id: str | None = None
    body: str | None = Field(default=None, max_length=4096, description="preview unsaved text instead")


class PreviewOut(BaseModel):
    text: str | None
    missing_variables: list[str]
    has_link: bool
    length: int
    errors: list[dict[str, Any]] = Field(default_factory=list)
    variant_id: str | None = None
    contact_id: str | None = None


class ValidateIn(BaseModel):
    body: str = Field(max_length=4096)


class ValidateOut(BaseModel):
    errors: list[dict[str, Any]]
    placeholders: list[str]
    variables: list[str]
    has_link: bool


# --------------------------------------------------------------------------------------------------------
# Campaigns
# --------------------------------------------------------------------------------------------------------
class CampaignBase(BaseModel):
    template_id: str | None = None
    personalization_mode: PersonalizationMode | None = None
    approval_mode: ApprovalMode | None = None
    window_start: datetime | None = None
    window_end: datetime | None = None
    business_hours_json: BusinessHours | None = Field(default=None, description="overrides the setting")
    wa_account_ids: list[str] | None = Field(default=None, max_length=10)
    daily_cap: int | None = Field(default=None, ge=1, le=10000, description="sends per day for this campaign")
    min_gap_seconds: int | None = Field(default=None, ge=0, le=86400)
    jitter_pct: int | None = Field(default=None, ge=0, le=100)
    no_links_first: bool | None = None
    dedupe_days: int | None = Field(default=None, ge=0, le=3650)

    def values(self, exclude_unset: bool = True) -> dict[str, Any]:
        data = self.model_dump(exclude_unset=exclude_unset)
        if "business_hours_json" in data and self.business_hours_json is not None:
            data["business_hours_json"] = self.business_hours_json.model_dump()
        for key in ("personalization_mode", "approval_mode"):
            if data.get(key) is not None:
                data[key] = str(getattr(data[key], "value", data[key]))
        return data


class CampaignCreateIn(CampaignBase):
    name: RequiredName


class CampaignPatchIn(CampaignBase):
    name: RequiredName | None = None


class CampaignOut(BaseModel):
    id: str
    name: str
    status: str
    audience_filter_json: dict[str, Any] | None
    template_id: str | None
    template_name: str | None
    personalization_mode: str
    approval_mode: str
    window_start: datetime | None
    window_end: datetime | None
    business_hours_json: dict[str, Any] | None
    wa_account_ids: list[str]
    daily_cap: int | None
    min_gap_seconds: int | None
    jitter_pct: int | None
    no_links_first: bool
    dedupe_days: int | None
    seed: int | None
    launched_at: datetime | None
    launched_by: str | None
    stats_json: dict[str, Any]
    counts: dict[str, int]
    created_at: datetime
    updated_at: datetime
    created_by: str | None


class CampaignPage(BaseModel):
    items: list[CampaignOut]
    total: int
    page: int
    page_size: int


class AudienceFilter(BaseModel):
    company_ids: list[str] | None = Field(default=None, max_length=20000)
    saved_view_id: str | None = None
    q: str | None = Field(default=None, max_length=200)
    audit_class: list[str] | None = None
    city: list[str] | None = None
    lifecycle_stage: list[str] | None = None
    tag: list[str] | None = None
    owner_user_id: str | None = None
    has_verified_mobile: bool | None = None
    is_archived: bool | None = None
    targeting_decision: str | None = None
    min_score: float | None = None
    not_contacted_days: int | None = Field(
        default=None,
        ge=1,
        le=3650,
        description="leave out companies contacted (message, call, e-mail, meeting) in the last N days; "
        "unlike dedupe_days they are not listed as excluded recipients",
    )


class AudienceIn(BaseModel):
    filter: AudienceFilter = Field(default_factory=AudienceFilter)


class AudienceOut(BaseModel):
    total: int
    included: int
    excluded: int
    by_reason: dict[str, int]


class PlanIn(CampaignBase):
    pass


class PlanOut(BaseModel):
    planned: int
    capacity: int
    window_start: datetime
    window_end: datetime
    first_send_at: datetime | None
    last_send_at: datetime | None
    min_gap_seconds: int
    jitter_pct: int
    buckets: dict[str, list[dict[str, Any]]]
    accounts: list[dict[str, Any]]


class RenderOut(BaseModel):
    rendered: int
    green: int
    yellow: int
    red: int
    approved: int
    counts: dict[str, int]


class RecipientOut(BaseModel):
    id: str
    campaign_id: str
    company_id: str | None
    company_name: str | None
    contact_id: str | None
    contact_name: str | None
    channel_id: str | None
    phone: str | None
    wa_exists: bool | None
    variant_id: str | None
    variant_label: str | None
    rendered_text: str | None
    ai_hook: str | None
    preflight: dict[str, Any]
    color: str | None
    status: str
    send_at: datetime | None
    planned_account_id: str | None
    render: dict[str, Any] | None = None
    message_id: str | None
    message_status: str | None
    reply_text: str | None = Field(default=None, description="the first customer message after the send")
    replied_at: datetime | None = None
    updated_at: datetime


class RecipientPage(BaseModel):
    items: list[RecipientOut]
    total: int
    page: int
    page_size: int
    counts_by_color: dict[str, int] = Field(
        default_factory=dict, description="green / yellow / red / none over the whole campaign"
    )


# --------------------------------------------------------------------------------------------------------
# Monitor and results (typed for the OpenAPI document)
# --------------------------------------------------------------------------------------------------------
class CampaignRef(BaseModel):
    id: str
    name: str
    status: str


class NextSend(BaseModel):
    scheduled_send_id: str
    recipient_id: str
    company_name: str | None
    send_at: datetime
    wa_account_id: str | None
    status: str
    attempts: int | None
    last_error: str | None
    overdue: bool


class TimelinePoint(BaseModel):
    hour: str
    planned: int
    sent: int


class RecentSend(BaseModel):
    at: datetime
    message_id: str
    conversation_id: str
    company_name: str | None
    status: str
    recipient_status: str | None
    error: str | None


class MonitorAccount(BaseModel):
    id: str
    label: str
    status: str
    sends_today: int
    cap_today: int
    consecutive_failures: int | None = None


class PlanHourBucket(BaseModel):
    start: str
    count: int


class PlanDayBucket(BaseModel):
    day: str
    count: int


class PlanBuckets(BaseModel):
    hours: list[PlanHourBucket] = Field(default_factory=list)
    days: list[PlanDayBucket] = Field(default_factory=list)


class PlanSummary(BaseModel):
    planned_at: str | None = None
    planned: int = 0
    capacity: int | None = None
    first_send_at: str | None = None
    last_send_at: str | None = None
    buckets: PlanBuckets | None = None
    accounts: list[dict[str, Any]] = Field(default_factory=list)


class MonitorOut(BaseModel):
    campaign: CampaignRef
    status: str
    pause_reason: str | None = None
    pause_reason_ar: str | None = None
    kill_switch: bool
    counts: dict[str, int]
    remaining: int
    next_sends: list[NextSend]
    timeline: list[TimelinePoint]
    recent: list[RecentSend]
    accounts: list[MonitorAccount]
    plan: PlanSummary | None = Field(
        default=None, description="the last plan (POST .../plan), with its buckets"
    )


class Funnel(BaseModel):
    recipients: int
    sent: int
    delivered: int
    read: int
    replied: int
    opted_out: int
    failed: int
    reply_rate: float | None
    read_rate: float | None


class VariantFunnel(Funnel):
    variant_id: str | None
    label: str


class ResultsOut(BaseModel):
    campaign: CampaignRef
    funnel: Funnel
    by_variant: list[VariantFunnel]
    excluded: dict[str, int]
    counts: dict[str, int]


class RecipientPatchIn(BaseModel):
    rendered_text: str | None = Field(default=None, min_length=1, max_length=4096)
    status: Literal["approved", "excluded", "pending"] | None = None

    @model_validator(mode="after")
    def _something(self) -> RecipientPatchIn:
        if self.rendered_text is None and self.status is None:
            raise ValueError("rendered_text or status is required")
        return self


class ApproveOut(BaseModel):
    approved: int
    counts: dict[str, int]


class ResumeOut(BaseModel):
    campaign: CampaignOut
    replanned: int


class SendNowOut(BaseModel):
    sent: bool | None = None
    scheduled_send_id: str | None = None
    message_id: str | None = None
    wa_message_id: str | None = None
    unknown_delivery: bool | None = None
    error: str | None = None
    final: bool | None = None
    consecutive_failures: int | None = None


# --------------------------------------------------------------------------------------------------------
# Sequences
# --------------------------------------------------------------------------------------------------------
class StepIn(BaseModel):
    delay_days: int = Field(ge=0, le=365)
    relative_to: Literal["send", "read"] = "send"
    template_id: str
    variant_id: str | None = Field(default=None, description="not stored (no column); variants are weighted")


class SequenceCreateIn(BaseModel):
    name: RequiredName
    description: str | None = Field(default=None, max_length=5000)
    is_active: bool = True
    steps: list[StepIn] = Field(default_factory=list, max_length=20)


class SequencePatchIn(BaseModel):
    name: RequiredName | None = None
    description: str | None = Field(default=None, max_length=5000)
    is_active: bool | None = None
    steps: list[StepIn] | None = Field(default=None, max_length=20)


class StepOut(BaseModel):
    id: str
    step_order: int
    delay_days: int
    relative_to: str
    delay_rule: str
    template_id: str | None
    template_name: str | None
    stop_on_reply: bool


class SequenceOut(BaseModel):
    id: str
    name: str
    description: str | None
    is_active: bool
    steps: list[StepOut]
    enrollment_counts: dict[str, int]
    created_at: datetime
    updated_at: datetime


class EnrollIn(BaseModel):
    company_ids: list[str] | None = Field(default=None, max_length=5000)
    campaign_id: str | None = None
    recipient_status: list[str] | None = Field(
        default=None,
        description="campaign recipients to enroll (default: sent, delivered, read = no reply yet)",
    )

    @model_validator(mode="after")
    def _source(self) -> EnrollIn:
        if not self.company_ids and not self.campaign_id:
            raise ValueError("company_ids or campaign_id is required")
        return self


class EnrollSkipped(BaseModel):
    company_id: str | None = None
    company_name: str | None = None
    reason: str


class EnrollOut(BaseModel):
    enrolled: int
    enrollment_ids: list[str]
    skipped: list[EnrollSkipped]


class EnrollmentOut(BaseModel):
    id: str
    sequence_id: str
    sequence_name: str | None
    company_id: str | None
    company_name: str | None
    contact_id: str | None
    contact_name: str | None
    contact_channel_id: str | None
    current_step: int
    steps_total: int
    state: str
    stop_reason: str | None
    next_run_at: datetime | None
    created_at: datetime
    updated_at: datetime


class EnrollmentPage(BaseModel):
    items: list[EnrollmentOut]
    total: int
    page: int
    page_size: int
