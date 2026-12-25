"""Company duplicates, merge and bulk actions (``/api/companies/duplicates|merge|bulk``).

These static paths live under the companies prefix; the companies router (mounted first, modules load in
alphabetical order) has ``GET /api/companies/{company_id}``, which would swallow ``/duplicates``; a hook
moves the routes of this module in front of the first parametrised ``/api/companies/{...}`` route.
"""

from __future__ import annotations

from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute
from starlette.routing import BaseRoute

from app.core import plugins
from app.core.deps import DB, AdminCtx, CurrentUser, RequestCtx
from app.schemas.common import ERROR_RESPONSES
from app.schemas.imports import BulkIn, BulkOut, DuplicatesOut, MergeIn, MergeOut
from app.services import dedupe

router = APIRouter(prefix="/companies", tags=["companies"], responses=ERROR_RESPONSES)


@router.get("/duplicates", response_model=DuplicatesOut)
def duplicates(db: DB, user: CurrentUser, include_archived: bool = False) -> DuplicatesOut:
    """Candidate groups sharing a normalised name, licence number, website domain or phone number."""

    return dedupe.find_duplicates(db, include_archived)


@router.post("/merge", response_model=MergeOut)
def merge(body: MergeIn, db: DB, ctx: AdminCtx) -> MergeOut:
    """Admin only. Re-point every relation to ``primary_id``, merge research (primary wins unless chosen),
    archive the duplicates with ``research_json.merged_into``."""

    out = dedupe.merge(db, ctx, body)
    db.commit()
    return out


@router.post("/bulk", response_model=BulkOut)
def bulk(body: BulkIn, db: DB, ctx: RequestCtx) -> BulkOut:
    """``tag`` / ``untag`` (tag id or name), ``assign_owner`` (user id or empty), ``set_lifecycle``,
    ``archive`` / ``unarchive``."""

    out = dedupe.bulk(db, ctx, body)
    db.commit()
    return out


_OWN_ENDPOINTS = {duplicates, merge, bulk}


def _router_paths(route: BaseRoute) -> list[str]:
    """Paths served by a top-level route: an APIRoute, or (FastAPI >= 0.140) an included-router wrapper."""

    original = getattr(route, "original_router", None)
    if original is not None:
        return [getattr(r, "path", "") for r in original.routes]
    return [getattr(route, "path", "")]


def _is_mine(route: BaseRoute) -> bool:
    if getattr(route, "original_router", None) is router:
        return True
    return isinstance(route, APIRoute) and route.endpoint in _OWN_ENDPOINTS


@plugins.on_startup
def _prioritise_static_company_routes(app: FastAPI) -> None:
    routes = app.router.routes
    mine = [r for r in routes if _is_mine(r)]
    if not mine:
        return
    for r in mine:
        routes.remove(r)
    index = next(
        (
            i
            for i, r in enumerate(routes)
            if any(p.startswith(("/companies/{", "/api/companies/{")) for p in _router_paths(r))
        ),
        len(routes),
    )
    routes[index:index] = mine
    mark = getattr(app.router, "_mark_routes_changed", None)
    if callable(mark):
        mark()
