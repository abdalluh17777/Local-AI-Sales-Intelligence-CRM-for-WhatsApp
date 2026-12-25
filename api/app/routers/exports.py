"""Exports: companies (.xlsx / .csv) and contacts (.xlsx), Arabic headers."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Query
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app.core.deps import DB, CurrentUser, split_multi
from app.core.time import riyadh_today
from app.schemas.common import ERROR_RESPONSES
from app.services import attachments, exports

router = APIRouter(prefix="/exports", tags=["exports"], responses=ERROR_RESPONSES)

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _send(path: Path, media_type: str, name: str) -> FileResponse:
    return FileResponse(
        path,
        media_type=media_type,
        headers={"Content-Disposition": attachments.content_disposition(name)},
        background=BackgroundTask(exports.remove, path),
    )


def _company_filters(
    q: str | None,
    audit_class: list[str] | None,
    city: list[str] | None,
    lifecycle_stage: list[str] | None,
    tag: list[str] | None,
    owner_user_id: str | None,
    has_verified_mobile: bool | None,
    is_archived: bool | None,
    targeting_decision: str | None,
    min_score: float | None,
    ids: list[str] | None = None,
) -> dict[str, Any]:
    selected = split_multi(ids)
    filters = {
        "q": q,
        "audit_class": split_multi(audit_class),
        "city": split_multi(city),
        "lifecycle_stage": split_multi(lifecycle_stage),
        "tag": split_multi(tag),
        "owner_user_id": owner_user_id,
        "has_verified_mobile": has_verified_mobile,
        "is_archived": is_archived,
        "targeting_decision": targeting_decision,
        "min_score": min_score,
    }
    if selected:
        # a hand-picked selection: exactly those companies (archived ones too); other filters still apply
        filters.update(ids=selected, is_archived=None)
    return filters


@router.get("/companies.xlsx", response_class=FileResponse, responses={200: {"content": {XLSX: {}}}})
def companies_xlsx(
    db: DB,
    user: CurrentUser,
    q: Annotated[str | None, Query(max_length=200)] = None,
    audit_class: Annotated[list[str] | None, Query()] = None,
    city: Annotated[list[str] | None, Query()] = None,
    lifecycle_stage: Annotated[list[str] | None, Query()] = None,
    tag: Annotated[list[str] | None, Query()] = None,
    owner_user_id: str | None = None,
    has_verified_mobile: bool | None = None,
    is_archived: bool | None = False,
    targeting_decision: str | None = None,
    min_score: float | None = None,
    ids: Annotated[list[str] | None, Query(description="only these companies (comma list)")] = None,
    columns: Annotated[list[str] | None, Query(description="column keys (comma list); default set")] = None,
    research: Annotated[bool, Query(description="1 = add every research_json field as a column")] = False,
    sort: str | None = None,
) -> FileResponse:
    """Same filters as ``GET /api/companies``."""

    filters = _company_filters(
        q,
        audit_class,
        city,
        lifecycle_stage,
        tag,
        owner_user_id,
        has_verified_mobile,
        is_archived,
        targeting_decision,
        min_score,
        ids,
    )
    headers, rows = exports.company_table(db, filters, split_multi(columns) or None, research, sort)
    path = exports.write_xlsx(headers, rows, "الشركات")
    return _send(path, XLSX, f"الشركات_{riyadh_today().isoformat()}.xlsx")


@router.get("/companies.csv", response_class=FileResponse, responses={200: {"content": {"text/csv": {}}}})
def companies_csv(
    db: DB,
    user: CurrentUser,
    q: Annotated[str | None, Query(max_length=200)] = None,
    audit_class: Annotated[list[str] | None, Query()] = None,
    city: Annotated[list[str] | None, Query()] = None,
    lifecycle_stage: Annotated[list[str] | None, Query()] = None,
    tag: Annotated[list[str] | None, Query()] = None,
    owner_user_id: str | None = None,
    has_verified_mobile: bool | None = None,
    is_archived: bool | None = False,
    targeting_decision: str | None = None,
    min_score: float | None = None,
    ids: Annotated[list[str] | None, Query(description="only these companies (comma list)")] = None,
    columns: Annotated[list[str] | None, Query()] = None,
    research: bool = False,
    sort: str | None = None,
) -> FileResponse:
    """UTF-8 with BOM so Excel shows Arabic correctly."""

    filters = _company_filters(
        q,
        audit_class,
        city,
        lifecycle_stage,
        tag,
        owner_user_id,
        has_verified_mobile,
        is_archived,
        targeting_decision,
        min_score,
        ids,
    )
    headers, rows = exports.company_table(db, filters, split_multi(columns) or None, research, sort)
    path = exports.write_csv(headers, rows)
    return _send(path, "text/csv; charset=utf-8", f"الشركات_{riyadh_today().isoformat()}.csv")


@router.get("/contacts.xlsx", response_class=FileResponse, responses={200: {"content": {XLSX: {}}}})
def contacts_xlsx(
    db: DB,
    user: CurrentUser,
    q: Annotated[str | None, Query(max_length=200)] = None,
    company_id: str | None = None,
    is_decision_maker: bool | None = None,
    consent_status: Annotated[list[str] | None, Query()] = None,
    has_whatsapp: bool | None = None,
) -> FileResponse:
    filters = {
        "q": q,
        "company_id": company_id,
        "is_decision_maker": is_decision_maker,
        "consent_status": split_multi(consent_status),
        "has_whatsapp": has_whatsapp,
    }
    headers, rows = exports.contact_table(db, filters)
    path = exports.write_xlsx(headers, rows, "جهات الاتصال")
    return _send(path, XLSX, f"جهات_الاتصال_{riyadh_today().isoformat()}.xlsx")
