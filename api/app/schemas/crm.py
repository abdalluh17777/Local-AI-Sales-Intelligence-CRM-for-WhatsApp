"""Companies, contacts, channels, tags, custom fields, saved views, search, notifications, audit."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from app.models.enums import (
    AuditClass,
    ChannelKind,
    ConsentStatus,
    CustomFieldType,
    EntityType,
    LifecycleStage,
    ViewEntityType,
)
from app.schemas.common import ORMModel


def _required_text(value: str) -> str:
    value = " ".join((value or "").split())
    if not value:
        raise ValueError("هذا الحقل مطلوب")
    return value


RequiredName = Annotated[str, Field(max_length=300), AfterValidator(_required_text)]
ShortText = Annotated[str, Field(max_length=300)]


# --------------------------------------------------------------------------------------------------------
# Tags
# --------------------------------------------------------------------------------------------------------
class TagBrief(ORMModel):
    id: str
    name: str
    color: str | None = None


class TagOut(TagBrief):
    usage_count: int = 0
    created_at: datetime


class TagCreateIn(BaseModel):
    name: Annotated[str, Field(max_length=100), AfterValidator(_required_text)]
    color: str | None = Field(default=None, max_length=20)


class TagPatchIn(BaseModel):
    name: Annotated[str, Field(max_length=100), AfterValidator(_required_text)] | None = None
    color: str | None = Field(default=None, max_length=20)


class TagAssignIn(BaseModel):
    entity_type: EntityType
    entity_ids: list[str] = Field(min_length=1, max_length=5000)
    tag_ids: list[str] = Field(min_length=1, max_length=100)


class TagAssignOut(BaseModel):
    count: int


# --------------------------------------------------------------------------------------------------------
# Channels and contacts
# --------------------------------------------------------------------------------------------------------
class ChannelIn(BaseModel):
    value_raw: Annotated[str, Field(max_length=320), AfterValidator(_required_text)]
    kind: ChannelKind | None = None
    is_primary: bool | None = None
    source: str | None = Field(default=None, max_length=100)
    confidence: float | None = Field(default=None, ge=0, le=1)


class ChannelPatchIn(BaseModel):
    value_raw: Annotated[str, Field(max_length=320), AfterValidator(_required_text)] | None = None
    kind: ChannelKind | None = None
    is_primary: bool | None = None
    source: str | None = Field(default=None, max_length=100)
    confidence: float | None = Field(default=None, ge=0, le=1)


class ChannelOut(ORMModel):
    id: str
    contact_id: str
    kind: ChannelKind
    value_raw: str
    value_e164: str | None
    value_normalized: str | None
    is_primary: bool
    wa_jid: str | None
    wa_checked_at: datetime | None
    wa_exists: bool | None
    wa_business_name: str | None
    source: str | None
    confidence: float | None
    created_at: datetime


class ContactBase(BaseModel):
    company_id: str | None = None
    role: str | None = Field(default=None, max_length=200)
    is_decision_maker: bool = False
    preferred_language: str | None = Field(default=None, max_length=10)
    preferred_channel: str | None = Field(default=None, max_length=20)
    preferred_time: str | None = Field(default=None, max_length=100)
    consent_status: ConsentStatus = ConsentStatus.unknown
    notes: str | None = Field(default=None, max_length=20000)


class ContactCreateIn(ContactBase):
    full_name: RequiredName
    channels: list[ChannelIn] = Field(default_factory=list, max_length=20)
    source: str | None = Field(
        default=None,
        max_length=100,
        description="manual (default), import, website, whatsapp, ai_suggestion, voice_memo",
    )


class ContactPatchIn(BaseModel):
    company_id: str | None = None
    full_name: RequiredName | None = None
    role: str | None = Field(default=None, max_length=200)
    is_decision_maker: bool | None = None
    preferred_language: str | None = Field(default=None, max_length=10)
    preferred_channel: str | None = Field(default=None, max_length=20)
    preferred_time: str | None = Field(default=None, max_length=100)
    consent_status: ConsentStatus | None = None
    notes: str | None = Field(default=None, max_length=20000)


class ContactOut(ORMModel):
    id: str
    company_id: str | None
    company_name: str | None = None
    full_name: str
    role: str | None
    is_decision_maker: bool
    preferred_language: str | None
    preferred_channel: str | None
    preferred_time: str | None
    consent_status: ConsentStatus
    opted_out_at: datetime | None
    notes: str | None
    source: str | None = None
    channels: list[ChannelOut] = Field(default_factory=list)
    tags: list[TagBrief] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    created_by: str | None
    updated_by: str | None


class OptOutIn(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)


# --------------------------------------------------------------------------------------------------------
# Companies
# --------------------------------------------------------------------------------------------------------
class CompanyFields(BaseModel):
    legal_name: ShortText | None = None
    type: str | None = Field(default=None, max_length=100)
    city: str | None = Field(default=None, max_length=100)
    region: str | None = Field(default=None, max_length=100)
    website: str | None = Field(default=None, max_length=500)
    linkedin: str | None = Field(default=None, max_length=500)
    general_phone: str | None = Field(default=None, max_length=200)
    general_email: str | None = Field(default=None, max_length=320)
    audit_class: AuditClass | None = None
    fit_score: float | None = None
    targeting_decision: str | None = Field(default=None, max_length=200)
    owner_user_id: str | None = None
    source: str | None = Field(default=None, max_length=200)
    research_json: dict[str, Any] | None = None
    notes_summary: str | None = Field(default=None, max_length=20000)


class CompanyCreateIn(CompanyFields):
    name: RequiredName
    lifecycle_stage: LifecycleStage = LifecycleStage.lead
    tag_ids: list[str] = Field(default_factory=list, max_length=100)


class FacetValue(BaseModel):
    value: str | None
    count: int


class CompanyFacetsOut(BaseModel):
    cities: list[FacetValue]
    types: list[FacetValue]
    classes: list[FacetValue]


class CompanyPatchIn(CompanyFields):
    name: RequiredName | None = None
    lifecycle_stage: LifecycleStage | None = None


class CompanyOut(ORMModel):
    id: str
    name: str
    name_normalized: str
    legal_name: str | None
    type: str | None
    city: str | None
    region: str | None
    website: str | None
    linkedin: str | None
    general_phone: str | None
    general_email: str | None
    lifecycle_stage: LifecycleStage
    audit_class: AuditClass | None
    fit_score: float | None
    targeting_decision: str | None
    owner_user_id: str | None
    source: str | None
    is_archived: bool
    research_json: dict[str, Any] | None
    notes_summary: str | None
    tags: list[TagBrief] = Field(default_factory=list)
    last_contact_at: datetime | None = Field(
        default=None, description="last logged call / e-mail / meeting (research_json._last_contact_at)"
    )
    last_contact_kind: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None
    updated_by: str | None

    @model_validator(mode="after")
    def _last_contact(self) -> CompanyOut:
        at, kind = last_contact_of(self.research_json)
        if self.last_contact_at is None:
            self.last_contact_at = at
        if self.last_contact_kind is None and kind:
            self.last_contact_kind = kind
        return self


def last_contact_of(research: Any) -> tuple[datetime | None, str | None]:
    """The last logged call / e-mail / meeting kept in ``research_json`` (``_last_contact_at``/``_kind``)."""

    r = research if isinstance(research, dict) else {}
    at = parse_contact_at(r.get("_last_contact_at") or r.get("last_contact_at"))
    kind = r.get("_last_contact_kind") or r.get("last_contact_kind")
    return at, (str(kind) if kind else None)


def parse_contact_at(raw: Any) -> datetime | None:
    """A stored last-contact time (ISO text) as a datetime; anything else is None."""

    if isinstance(raw, str) and raw:
        try:
            return datetime.fromisoformat(raw)
        except ValueError:
            return None
    return None


# The most companies one brief lookup returns (= the largest campaign audience, app.campaigns.audience).
MAX_BRIEFS = 20000


class CompanyBriefOut(BaseModel):
    """A company row for pickers (campaign audience): the grid columns without the heavy research data."""

    id: str
    name: str
    city: str | None
    audit_class: AuditClass | None
    fit_score: float | None
    lifecycle_stage: LifecycleStage
    is_archived: bool
    last_contact_at: datetime | None = None


class CompanyBriefsIn(BaseModel):
    """The filters of ``GET /api/companies`` in a body, optionally limited to ``ids`` (no URL length cap)."""

    ids: list[str] | None = Field(
        default=None, max_length=MAX_BRIEFS, description="only these companies ([] = none)"
    )
    q: str | None = Field(default=None, max_length=200)
    audit_class: list[str] | None = None
    city: list[str] | None = None
    lifecycle_stage: list[str] | None = None
    tag: list[str] | None = Field(default=None, description="tag ids or names (any)")
    owner_user_id: str | None = None
    has_verified_mobile: bool | None = None
    is_archived: bool | None = Field(
        default=False, description="false (default) = active only, true = archived only, null = both"
    )
    targeting_decision: str | None = None
    min_score: float | None = None
    sort: str = Field(default="-fit_score", max_length=100)


class CompanyBriefsOut(BaseModel):
    items: list[CompanyBriefOut]
    total: int = Field(description="companies matching; items stop at MAX_BRIEFS (20000)")


class CompanyCounts(BaseModel):
    open_tasks: int
    conversations: int
    deals: int


class CompanyDetailOut(CompanyOut):
    contacts: list[ContactOut] = Field(default_factory=list)
    custom_values: dict[str, Any] = Field(default_factory=dict)
    counts: CompanyCounts


# --------------------------------------------------------------------------------------------------------
# Custom fields
# --------------------------------------------------------------------------------------------------------
FieldKey = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,49}$")]


class CustomFieldCreateIn(BaseModel):
    entity_type: EntityType
    key: FieldKey
    label_ar: Annotated[str, Field(max_length=200), AfterValidator(_required_text)]
    type: CustomFieldType
    options: list[str] | None = Field(default=None, max_length=200)
    is_required: bool = False
    order: int = 0


class CustomFieldPatchIn(BaseModel):
    label_ar: Annotated[str, Field(max_length=200), AfterValidator(_required_text)] | None = None
    options: list[str] | None = Field(default=None, max_length=200)
    is_required: bool | None = None
    order: int | None = None


class CustomFieldOut(ORMModel):
    id: str
    entity_type: EntityType
    key: str
    label_ar: str
    type: CustomFieldType
    options: list[str] | None
    is_required: bool
    order: int
    created_at: datetime


# --------------------------------------------------------------------------------------------------------
# Saved views
# --------------------------------------------------------------------------------------------------------
class ViewCreateIn(BaseModel):
    entity_type: ViewEntityType
    name: Annotated[str, Field(max_length=200), AfterValidator(_required_text)]
    filters_json: dict[str, Any] = Field(default_factory=dict)
    columns_json: list[Any] = Field(default_factory=list)
    sort_json: Any = None
    is_shared: bool = False


class ViewPatchIn(BaseModel):
    name: Annotated[str, Field(max_length=200), AfterValidator(_required_text)] | None = None
    filters_json: dict[str, Any] | None = None
    columns_json: list[Any] | None = None
    sort_json: Any = None
    is_shared: bool | None = None


class ViewOut(ORMModel):
    id: str
    entity_type: ViewEntityType
    name: str
    filters_json: dict[str, Any] | None
    columns_json: Any
    sort_json: Any
    owner_user_id: str
    is_shared: bool
    is_owner: bool = False
    created_at: datetime
    updated_at: datetime


# --------------------------------------------------------------------------------------------------------
# Search
# --------------------------------------------------------------------------------------------------------
class SearchCompany(BaseModel):
    id: str
    name: str
    city: str | None
    audit_class: str | None
    is_archived: bool = False


class SearchContact(BaseModel):
    id: str
    full_name: str
    company_id: str | None
    company_name: str | None
    role: str | None


class SearchMessage(BaseModel):
    id: str
    conversation_id: str
    snippet: str = Field(description="normalised text; matches wrapped in <mark>...</mark>, no other markup")
    occurred_at: datetime


class SearchOut(BaseModel):
    companies: list[SearchCompany] = Field(default_factory=list)
    contacts: list[SearchContact] = Field(default_factory=list)
    messages: list[SearchMessage] = Field(default_factory=list)


# --------------------------------------------------------------------------------------------------------
# Notifications and audit
# --------------------------------------------------------------------------------------------------------
class NotificationOut(ORMModel):
    id: str
    user_id: str
    kind: str
    title: str
    body: str | None
    link: str | None
    read_at: datetime | None
    created_at: datetime


class NotificationPage(BaseModel):
    items: list[NotificationOut]
    total: int
    page: int
    page_size: int
    unread_count: int


class AuditOut(ORMModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    actor_user_id: str | None
    actor_name: str | None = None
    actor_label: str | None = Field(default=None, description="token:<name> when an API token acted")
    action: str
    entity_type: str | None
    entity_id: str | None
    before_json: dict[str, Any] | None
    after_json: dict[str, Any] | None
    at: datetime
    ip: str | None
