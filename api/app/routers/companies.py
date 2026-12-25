"""Companies."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query
from fastapi.responses import Response

from app.core.deps import DB, AdminCtx, CurrentUser, Paging, RequestCtx, split_multi
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.crm import (
    CompanyBriefsIn,
    CompanyBriefsOut,
    CompanyCreateIn,
    CompanyDetailOut,
    CompanyFacetsOut,
    CompanyOut,
    CompanyPatchIn,
)
from app.services import companies

router = APIRouter(prefix="/companies", tags=["companies"], responses=ERROR_RESPONSES)


@router.get("", response_model=Page[CompanyOut])
def list_companies(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    q: Annotated[str | None, Query(max_length=200, description="FTS + prefix on the normalised name")] = None,
    audit_class: Annotated[list[str] | None, Query()] = None,
    city: Annotated[list[str] | None, Query()] = None,
    lifecycle_stage: Annotated[list[str] | None, Query()] = None,
    tag: Annotated[list[str] | None, Query(description="tag ids or names (any)")] = None,
    owner_user_id: str | None = None,
    has_verified_mobile: bool | None = None,
    is_archived: Annotated[
        bool | None, Query(description="false (default) = active only, true = archived only")
    ] = False,
    targeting_decision: str | None = None,
    min_score: float | None = None,
) -> Page[CompanyOut]:
    items, total = companies.list_companies(
        db,
        paging,
        q=q,
        audit_class=split_multi(audit_class),
        city=split_multi(city),
        lifecycle_stage=split_multi(lifecycle_stage),
        tag=split_multi(tag),
        owner_user_id=owner_user_id,
        has_verified_mobile=has_verified_mobile,
        is_archived=is_archived,
        targeting_decision=targeting_decision,
        min_score=min_score,
    )
    return Page[CompanyOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.get("/facets", response_model=CompanyFacetsOut)
def company_facets(
    db: DB,
    user: CurrentUser,
    is_archived: Annotated[
        bool | None, Query(description="false (default) = active companies, true = archived ones")
    ] = False,
) -> dict:
    """Distinct cities, types and audit classes with counts (``value: null`` = not set)."""

    return companies.facets(db, is_archived)


@router.post("/brief", response_model=CompanyBriefsOut)
def company_briefs(body: CompanyBriefsIn, db: DB, user: CurrentUser) -> CompanyBriefsOut:
    """Light rows of every company matching the list filters (and ``ids``), for pickers such as the campaign
    audience: «select all results» and restoring a saved selection, without the URL length limit of a GET."""

    filters = body.model_dump(exclude={"sort"})
    for key in ("audit_class", "city", "lifecycle_stage", "tag"):
        filters[key] = split_multi(filters[key])
    items, total = companies.company_briefs(db, sort=body.sort, **filters)
    return CompanyBriefsOut(items=items, total=total)


@router.post("", response_model=CompanyOut, status_code=201)
def create_company(body: CompanyCreateIn, db: DB, ctx: RequestCtx) -> CompanyOut:
    company = companies.create_company(db, ctx, body)
    db.commit()
    return companies.to_out(db, company)


@router.get("/{company_id}", response_model=CompanyDetailOut)
def get_company(company_id: str, db: DB, user: CurrentUser) -> CompanyDetailOut:
    return companies.detail(db, company_id)


@router.patch("/{company_id}", response_model=CompanyOut)
def update_company(company_id: str, body: CompanyPatchIn, db: DB, ctx: RequestCtx) -> CompanyOut:
    company = companies.update_company(db, ctx, company_id, body)
    db.commit()
    return companies.to_out(db, company)


@router.post("/{company_id}/archive", response_model=CompanyOut)
def archive(company_id: str, db: DB, ctx: RequestCtx) -> CompanyOut:
    company = companies.set_archived(db, ctx, company_id, True)
    db.commit()
    return companies.to_out(db, company)


@router.post("/{company_id}/unarchive", response_model=CompanyOut)
def unarchive(company_id: str, db: DB, ctx: RequestCtx) -> CompanyOut:
    company = companies.set_archived(db, ctx, company_id, False)
    db.commit()
    return companies.to_out(db, company)


@router.delete("/{company_id}", status_code=204, response_class=Response)
def delete_company(company_id: str, db: DB, ctx: AdminCtx) -> Response:
    companies.delete_company(db, ctx, company_id)
    db.commit()
    return Response(status_code=204)
