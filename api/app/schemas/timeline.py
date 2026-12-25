"""Timeline: activities (manual logging), notes and attachments."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from app.models.enums import EntityType
from app.schemas.common import ORMModel


def _required_text(value: str) -> str:
    value = (value or "").strip()
    if not value:
        raise ValueError("هذا الحقل مطلوب")
    return value


ManualKind = Literal["call", "email", "meeting", "note"]


class ActivityPayloadIn(BaseModel):
    """Structured details of a manually logged call/e-mail/meeting (extra keys are kept)."""

    model_config = ConfigDict(extra="allow")

    outcome: str | None = Field(default=None, max_length=200)
    duration_min: int | None = Field(default=None, ge=0, le=24 * 60)
    direction: Literal["inbound", "outbound"] | None = None
    next_action: str | None = Field(default=None, max_length=500)
    next_followup_at: datetime | None = None


class ActivityCreateIn(BaseModel):
    kind: ManualKind
    company_id: str | None = None
    contact_id: str | None = None
    deal_id: str | None = None
    summary: Annotated[str, Field(max_length=5000), AfterValidator(_required_text)]
    payload_json: ActivityPayloadIn | None = None
    occurred_at: datetime | None = None


class ActivityOut(ORMModel):
    id: str
    kind: str
    company_id: str | None
    company_name: str | None = None
    contact_id: str | None
    contact_name: str | None = None
    deal_id: str | None
    ref_table: str | None
    ref_id: str | None
    summary: str | None
    payload_json: dict[str, Any] | None
    occurred_at: datetime
    actor_user_id: str | None
    actor_name: str | None = None
    created_at: datetime


class ActivityCreatedOut(BaseModel):
    activity: ActivityOut
    followup_task_id: str | None = None


# --------------------------------------------------------------------------------------------------------
# Notes
# --------------------------------------------------------------------------------------------------------
class NoteCreateIn(BaseModel):
    entity_type: EntityType
    entity_id: str
    body_md: Annotated[str, Field(max_length=50000), AfterValidator(_required_text)]
    is_pinned: bool = False


class NotePatchIn(BaseModel):
    body_md: Annotated[str, Field(max_length=50000), AfterValidator(_required_text)] | None = None
    is_pinned: bool | None = None


class NoteOut(ORMModel):
    id: str
    entity_type: str
    entity_id: str
    body_md: str
    is_pinned: bool
    created_at: datetime
    updated_at: datetime
    created_by: str | None
    author_name: str | None = None
    updated_by: str | None


# --------------------------------------------------------------------------------------------------------
# Attachments
# --------------------------------------------------------------------------------------------------------
class AttachmentOut(ORMModel):
    id: str
    entity_type: str
    entity_id: str
    file_name: str
    mime: str | None
    size: int | None
    sha256: str | None
    stored_path: str
    download_url: str = ""
    created_at: datetime
    created_by: str | None
