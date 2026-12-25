"""Shared schema pieces: the paginated envelope and the error envelope."""

from __future__ import annotations

from typing import Any, Generic, TypeVar

from pydantic import BaseModel, ConfigDict, Field

T = TypeVar("T")


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Page(BaseModel, Generic[T]):  # noqa: UP046 - pydantic generic models
    items: list[T]
    total: int
    page: int
    page_size: int


class ErrorInfo(BaseModel):
    code: str
    message_ar: str
    detail: Any = None


class ErrorOut(BaseModel):
    error: ErrorInfo


class CountOut(BaseModel):
    count: int = Field(description="rows affected")


ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    401: {"model": ErrorOut, "description": "auth_required"},
    403: {"model": ErrorOut, "description": "forbidden"},
    404: {"model": ErrorOut, "description": "not_found"},
    409: {"model": ErrorOut, "description": "conflict"},
    422: {"model": ErrorOut, "description": "validation"},
}
