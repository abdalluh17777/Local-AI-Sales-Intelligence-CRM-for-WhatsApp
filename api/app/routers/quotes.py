"""Quotes: create/edit/status, RTL HTML and PDF (Playwright Chromium)."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import HTMLResponse

from app.core.deps import DB, CurrentUser, RequestCtx
from app.schemas.common import ERROR_RESPONSES
from app.schemas.deals import QuoteCreateIn, QuoteOut, QuotePatchIn, QuoteStatusIn
from app.schemas.timeline import AttachmentOut
from app.services import attachments, quotes

router = APIRouter(prefix="/quotes", tags=["quotes"], responses=ERROR_RESPONSES)


@router.get("", response_model=list[QuoteOut])
def list_quotes(db: DB, user: CurrentUser, deal_id: str | None = None) -> list[QuoteOut]:
    return [quotes.to_out(db, q) for q in quotes.list_quotes(db, deal_id)]


@router.post("", response_model=QuoteOut, status_code=201)
def create_quote(body: QuoteCreateIn, db: DB, ctx: RequestCtx) -> QuoteOut:
    """Number ``Q-YYYY-NNNN``; without items one line is built from the deal plan and value."""

    quote = quotes.create_quote(db, ctx, body)
    db.commit()
    return quotes.to_out(db, quote)


@router.get("/{quote_id}", response_model=QuoteOut)
def get_quote(quote_id: str, db: DB, user: CurrentUser) -> QuoteOut:
    return quotes.to_out(db, quotes.get_quote(db, quote_id))


@router.patch("/{quote_id}", response_model=QuoteOut)
def update_quote(quote_id: str, body: QuotePatchIn, db: DB, ctx: RequestCtx) -> QuoteOut:
    quote = quotes.update_quote(db, ctx, quote_id, body)
    db.commit()
    return quotes.to_out(db, quote)


@router.post("/{quote_id}/status", response_model=QuoteOut)
def set_status(quote_id: str, body: QuoteStatusIn, db: DB, ctx: RequestCtx) -> QuoteOut:
    quote = quotes.set_status(db, ctx, quote_id, body.status)
    db.commit()
    return quotes.to_out(db, quote)


@router.get("/{quote_id}/html", response_class=HTMLResponse)
def quote_html(quote_id: str, db: DB, user: CurrentUser) -> HTMLResponse:
    return HTMLResponse(quotes.render_html(db, quotes.get_quote(db, quote_id)))


@router.post(
    "/{quote_id}/pdf",
    response_model=AttachmentOut,
    status_code=201,
    responses={503: {"description": "pdf_unavailable (Chromium missing)"}},
)
def quote_pdf(quote_id: str, db: DB, ctx: RequestCtx) -> AttachmentOut:
    """Render to ``data\\attachments\\quotes\\<number>.pdf``, attach it to the deal and log an activity."""

    att = quotes.render_pdf(db, ctx, quote_id)
    db.commit()
    return attachments.to_out(att)
