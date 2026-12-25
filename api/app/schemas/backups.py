"""Backups and restore."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


class BackupOut(BaseModel):
    name: str
    size: int
    created_at: datetime
    reason: str | None = None
    manifest: dict[str, Any] | None = None


class BackupCreateIn(BaseModel):
    reason: str = Field(default="manual", max_length=100)


class RestoreIn(BaseModel):
    confirm: Literal["RESTORE"] = Field(description='must be the literal text "RESTORE"')


class RestoreOut(BaseModel):
    restored_db: str
    safety_backup: str
    manifest: dict[str, Any] | None
    integrity: str
    instructions_ar: str
    steps: list[str]
