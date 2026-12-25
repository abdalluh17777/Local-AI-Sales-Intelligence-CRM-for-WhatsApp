"""Pydantic I/O models of the AI and memory endpoints."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.enums import LifecycleStage, MemoryKind


class _ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# --------------------------------------------------------------------------------------------------------
# Memory
# --------------------------------------------------------------------------------------------------------
class MemoryIn(BaseModel):
    kind: MemoryKind
    title: str = Field(min_length=1, max_length=300)
    body_md: str = Field(min_length=1, max_length=60000)
    tags: list[str] = Field(default_factory=list, max_length=40)
    priority: int = Field(default=3, ge=1, le=5)
    company_id: str | None = None
    source_url: str | None = Field(default=None, max_length=500)
    verified_on: date | None = None


class CompanyNoteIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    body_md: str = Field(min_length=1, max_length=20000)
    tags: list[str] = Field(default_factory=list, max_length=40)
    priority: int = Field(default=2, ge=1, le=5)


class MemoryPatchIn(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    body_md: str | None = Field(default=None, min_length=1, max_length=60000)
    tags: list[str] | None = Field(default=None, max_length=40)
    priority: int | None = Field(default=None, ge=1, le=5)
    source_url: str | None = Field(default=None, max_length=500)
    verified_on: date | None = None


class MemoryOut(BaseModel):
    id: str
    key: str
    kind: str
    company_id: str | None
    company_name: str | None = None
    title: str
    body_md: str
    version: int
    is_active: bool
    source_url: str | None
    verified_on: date | None
    priority: int
    tags: list[str]
    origin: str
    path: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None
    updated_by: str | None


class MemoryVersionOut(BaseModel):
    id: str
    version: int
    is_active: bool
    title: str
    created_at: datetime
    created_by: str | None


class MemoryDetailOut(MemoryOut):
    versions: list[MemoryVersionOut] = Field(default_factory=list)


class MemoryList(BaseModel):
    items: list[MemoryOut]
    total: int


class ReloadOut(BaseModel):
    root: str
    files: int
    created: list[str]
    updated: list[str]
    reactivated: list[str]
    unchanged: int
    deactivated: list[str]
    skipped: list[str]
    errors: list[dict[str, str]]


class AskIn(BaseModel):
    question: str = Field(min_length=2, max_length=2000)
    company_id: str | None = None


class BundleOut(BaseModel):
    job_kind: str
    text: str
    messages_text: str
    tokens: int
    budget: int
    wanted_tags: list[str]
    manifest: list[dict[str, Any]]
    dropped: list[dict[str, Any]]


# --------------------------------------------------------------------------------------------------------
# Jobs and suggestions
# --------------------------------------------------------------------------------------------------------
class AiJobOut(_ORM):
    id: str
    kind: str
    status: str
    prompt_version: str | None
    model: str | None
    latency_ms: int | None
    tokens_in: int | None
    tokens_out: int | None
    error: str | None
    created_at: datetime | None = None
    created_by: str | None


class AiJobDetailOut(AiJobOut):
    input_ref_json: dict[str, Any] | None
    output_json: dict[str, Any] | None


class SuggestionOut(BaseModel):
    id: str
    job_id: str | None
    kind: str
    conversation_id: str | None
    company_id: str | None
    contact_id: str | None
    payload: dict[str, Any]
    decision: str
    decided_by: str | None
    decided_at: datetime | None
    final_text: str | None
    created_at: datetime | None


class AiResultOut(BaseModel):
    job: AiJobOut
    output: dict[str, Any]
    flags: list[str]
    suggestions: list[SuggestionOut]


class SuggestionList(BaseModel):
    items: list[SuggestionOut]
    total: int


class ApplyIn(BaseModel):
    """What to apply when accepting an ``update``/``contact`` suggestion. Omitted = everything suggested.

    ``lifecycle_stage`` / ``next_followup_days`` accept ``true`` (use the suggested value) or an
    explicit value.
    """

    lifecycle_stage: LifecycleStage | bool | None = None
    next_followup_days: int | bool | None = Field(default=None)
    tasks: bool | None = None
    new_contact: bool | None = None
    opt_out: bool | None = None
    activity: bool | None = Field(
        default=None,
        description="call_note: log the call activity (default true; false = only tasks/contacts)",
    )

    @model_validator(mode="after")
    def _days(self) -> ApplyIn:
        d = self.next_followup_days
        if isinstance(d, int) and not isinstance(d, bool) and not 0 <= d <= 365:
            raise ValueError("next_followup_days must be 0..365")
        return self


class AcceptIn(BaseModel):
    final_text: str | None = Field(default=None, max_length=4000)
    apply: ApplyIn | None = None


class RejectIn(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)


class DecisionOut(BaseModel):
    suggestion: SuggestionOut
    applied: dict[str, Any]
    messages_ar: list[str]


class JobsOut(BaseModel):
    items: list[AiJobDetailOut]
    stats: dict[str, dict[str, Any]]


class DigestOut(BaseModel):
    day: str
    digest_md: str
    cached: bool
    flags: list[str]
    job: AiJobOut


class KeeperOut(BaseModel):
    """The model keeper (``app.ai.keeper``): loads the model on the GPU at startup and keeps it loaded."""

    running: bool
    keep_loaded: bool = Field(description="the keeper keeps the model loaded (ai.enabled and ai.keep_loaded)")
    loading: bool = Field(description="a load of a model that was not loaded is in flight")
    model: str | None = None
    warmed_at: datetime | None = Field(default=None, description="last load of the model into VRAM")
    last_ping_at: datetime | None = Field(default=None, description="last load / keep-alive call")
    load_seconds: float | None = Field(default=None, description="duration of the last load")
    error: str | None = Field(default=None, description="reason of the last failed attempt (gpu_memory...)")
    error_ar: str | None = None
    keep_alive: str = Field(description="Ollama keep_alive sent with every request")
    ping_seconds: float


class StatusOut(BaseModel):
    enabled: bool
    model: str
    settings: dict[str, Any]
    ollama: dict[str, Any]
    prompt_versions: dict[str, str]
    latency: dict[str, dict[str, Any]]
    auto_hooks: bool
    keeper: KeeperOut | None = None


# --------------------------------------------------------------------------------------------------------
# Job inputs
# --------------------------------------------------------------------------------------------------------
class ProofreadIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    placeholders: list[str] = Field(default_factory=list, max_length=50)
    purpose: str | None = Field(default=None, max_length=20)
    company_id: str | None = None
    conversation_id: str | None = None


class OpeningDraftsIn(BaseModel):
    company_id: str
    contact_id: str | None = None
    referrer_name: str | None = Field(default=None, max_length=200)


class HookIn(BaseModel):
    company_id: str
    contact_id: str | None = None


class ConversationIn(BaseModel):
    conversation_id: str


class ExtractContactsIn(BaseModel):
    text: str = Field(min_length=3, max_length=8000)
    company_id: str | None = None


class TemplateVariantsIn(BaseModel):
    template_id: str | None = None
    body: str | None = Field(default=None, max_length=4000)
    purpose: str | None = Field(default=None, max_length=20)

    @model_validator(mode="after")
    def _one(self) -> TemplateVariantsIn:
        if not self.template_id and not (self.body and self.body.strip()):
            raise ValueError("template_id or body is required")
        return self


class ObjectionIn(BaseModel):
    question: str = Field(min_length=2, max_length=2000)
    conversation_id: str | None = None
    company_id: str | None = None


class ShiftSummaryIn(BaseModel):
    shift_id: str


class CallNotesIn(BaseModel):
    transcript: str = Field(min_length=5, max_length=8000)
    company_id: str | None = None
    contact_id: str | None = None
