"""Import wizard, duplicate detection, merge and bulk actions."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.schemas.common import ORMModel

ImportMode = Literal["append", "update_and_append", "review"]
Decision = Literal["skip", "update", "create"]


class SheetInfo(BaseModel):
    name: str
    rows: int
    cols: int
    score: float
    header_row: int
    has_name: bool


class TargetFieldOut(BaseModel):
    key: str
    label_ar: str
    kind: str


class AnalysisOut(BaseModel):
    import_id: str
    file_name: str
    sheets: list[SheetInfo]
    suggested_sheet: str | None
    suggested_header_row: int
    headers: list[str]
    suggested_mapping: dict[str, str] = Field(description="target field -> source header")
    sample_rows: list[dict[str, Any]]
    target_fields: list[TargetFieldOut]
    audit_sheets: dict[str, bool] = Field(
        default_factory=dict, description="enrichment sheets found (التدقيق_النهائي, الحملة_الأولى)"
    )


class PreviewIn(BaseModel):
    sheet: str | None = None
    header_row: int | None = Field(default=None, ge=1, le=1000)
    mapping: dict[str, str] | None = Field(
        default=None, description="target field -> header; null = suggested"
    )
    mode: ImportMode = "append"


class RowWarning(BaseModel):
    row: int
    field: str | None
    code: str
    message_ar: str


class DuplicateMatchOut(BaseModel):
    company_id: str
    name: str
    reason: Literal["license", "name+phone", "name+domain", "name+email", "name_only"]
    strength: Literal["strong", "probable"]


class DuplicateRowOut(BaseModel):
    row: int
    name: str
    matches: list[DuplicateMatchOut]
    default_decision: Decision


class PreviewOut(BaseModel):
    import_id: str
    sheet: str
    header_row: int
    mapping: dict[str, str]
    rows_detected: int
    valid: int
    rejected: int
    warnings: list[RowWarning]
    duplicates: list[DuplicateRowOut]
    sample_rows: list[dict[str, Any]] = Field(default_factory=list)


class CommitIn(PreviewIn):
    decisions: dict[str, Decision] = Field(default_factory=dict, description="excel row number -> decision")
    tag: str | None = Field(default=None, max_length=100)
    merge_audit_sheets: bool | None = Field(
        default=None, description="default: true when التدقيق_النهائي / الحملة_الأولى exist"
    )


class CommitOut(BaseModel):
    import_id: str
    status: str
    sheet: str
    mode: ImportMode
    rows_detected: int
    rows_imported: int
    rows_updated: int
    rows_skipped: int
    rows_rejected: int
    duplicates_detected: int
    contacts_created: int
    channels_created: int
    channels_skipped: int
    tagged: int
    first_campaign_tagged: int
    enriched_from_audit: int
    backup_path: str | None
    warnings: list[RowWarning]


class ImportOut(ORMModel):
    id: str
    file_name: str
    sheet: str | None
    mode: str | None
    status: str
    mapping_json: dict[str, Any] | None
    rows_detected: int
    rows_imported: int
    rows_updated: int
    rows_skipped: int
    duplicates_json: Any
    backup_path: str | None
    error: str | None
    created_at: datetime
    created_by: str | None


# --------------------------------------------------------------------------------------------------------
# Duplicates, merge, bulk
# --------------------------------------------------------------------------------------------------------
class DuplicateCompany(BaseModel):
    id: str
    name: str
    city: str | None
    audit_class: str | None
    lifecycle_stage: str
    website: str | None
    created_at: datetime


class DuplicateGroup(BaseModel):
    reasons: list[Literal["name", "license", "domain", "phone"]]
    keys: list[str]
    companies: list[DuplicateCompany]


class DuplicatesOut(BaseModel):
    groups: list[DuplicateGroup]
    total: int


class MergeIn(BaseModel):
    primary_id: str
    duplicate_ids: list[str] = Field(min_length=1, max_length=50)
    field_choices: dict[str, str] = Field(
        default_factory=dict, description="company field (or research_json) -> company id whose value wins"
    )


class MergeOut(BaseModel):
    primary_id: str
    merged_ids: list[str]
    moved: dict[str, int]


BulkAction = Literal["tag", "untag", "assign_owner", "set_lifecycle", "archive", "unarchive"]


class BulkIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=5000)
    action: BulkAction
    value: str | None = None


class BulkOut(BaseModel):
    action: BulkAction
    requested: int
    changed: int
