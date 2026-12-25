"""Global search for the command palette."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.core.deps import DB, CurrentUser, split_multi
from app.db.fts import SEARCH_KINDS
from app.schemas.common import ERROR_RESPONSES
from app.schemas.crm import SearchOut
from app.services.search import global_search

router = APIRouter(prefix="/search", tags=["search"], responses=ERROR_RESPONSES)


@router.get("", response_model=SearchOut)
def search(
    db: DB,
    user: CurrentUser,
    q: Annotated[str, Query(max_length=200)] = "",
    kinds: Annotated[list[str] | None, Query(description="companies,contacts,messages")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> SearchOut:
    wanted = [k for k in split_multi(kinds)] or list(SEARCH_KINDS)
    return global_search(db, q, wanted, limit)
