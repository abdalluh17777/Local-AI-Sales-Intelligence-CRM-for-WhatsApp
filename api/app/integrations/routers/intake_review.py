"""The «طلب من الموقع» card of a company: a website request that matched this
company waits in ``research_json._intake_pending`` until a person merges it (adds the submitted channels)
or dismisses it. People only (admin or operator): API tokens get 403 ``token_forbidden``."""

from __future__ import annotations

from fastapi import APIRouter

from app.core.deps import DB, RequestCtx
from app.integrations.intake import dismiss_request, merge_request
from app.integrations.schemas import IntakeDismissIn, IntakeMergeIn, IntakeReviewOut
from app.schemas.common import ERROR_RESPONSES

router = APIRouter(prefix="/companies", tags=["integrations"], responses=ERROR_RESPONSES)


@router.post("/{company_id}/intake/merge", response_model=IntakeReviewOut)
def merge(company_id: str, body: IntakeMergeIn, db: DB, ctx: RequestCtx) -> dict:
    """«دمج»: the submitted phone / e-mail join ``contact_id`` (a contact of this company) or a new contact;
    channels that already belong to someone are skipped (``skipped_channels``). The company gets the tag
    «موقع». 404 ``no_intake_pending`` when nothing waits."""

    result = merge_request(db, ctx, company_id, body.entry_id, body.contact_id, body.full_name)
    db.commit()
    return result


@router.post("/{company_id}/intake/dismiss", response_model=IntakeReviewOut)
def dismiss(company_id: str, body: IntakeDismissIn, db: DB, ctx: RequestCtx) -> dict:
    """«تجاهل»: forget one request (``entry_id``) or all of them; nothing else changes."""

    result = dismiss_request(db, ctx, company_id, body.entry_id)
    db.commit()
    return result
