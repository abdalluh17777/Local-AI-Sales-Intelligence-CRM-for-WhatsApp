"""Website lead intake (``POST /api/intake/lead``): for an API token with the ``intake`` (or ``write``)
scope; a signed-in user may call it too. Rate-limited per caller (20/minute, 200/day) and deduplicated
(10 minutes)."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response

from app.core.deps import DB, RequestCtx
from app.core.principal import token_principal
from app.integrations.intake import check_rate, intake_lead
from app.integrations.schemas import LeadIn, LeadOut
from app.schemas.common import ERROR_RESPONSES

router = APIRouter(prefix="/intake", tags=["integrations"], responses=ERROR_RESPONSES)


@router.post("/lead", response_model=LeadOut, status_code=201)
def lead(body: LeadIn, request: Request, response: Response, db: DB, ctx: RequestCtx) -> dict:
    """201 with the new or matched records; 200 ``duplicate: true`` for the same submission within 10 minutes;
    429 ``rate_limited`` (``Retry-After``) over 20 calls a minute or 200 a day. A phone, e-mail or company
    name that matches an existing record never changes it: the request waits on that company («طلب من
    الموقع», ``pending_review: true``) with a note and a task due at the next business hour."""

    principal = token_principal(request)
    check_rate(f"token:{principal.token_id}" if principal is not None else f"user:{ctx.user_id}")
    result = intake_lead(db, ctx, body.model_dump())
    if result.get("duplicate"):
        response.status_code = 200
        return result
    db.commit()
    return result
