"""Quotes: numbering ``Q-YYYY-NNNN``, VAT totals, RTL HTML rendering (Jinja2) and PDF via Playwright Chromium.

``totals_json`` holds the computed totals (and the VAT flag); notes, validity and issue date live in
``meta_json`` (migration 0002; older rows kept them inside ``totals_json`` and are still read).
"""

from __future__ import annotations

import logging
import os
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from jinja2 import Environment, FileSystemLoader, select_autoescape
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.time import riyadh_today
from app.core.ws import hub
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.deals import Deal, Quote
from app.models.timeline import Attachment
from app.schemas.deals import QuoteCreateIn, QuoteItem, QuoteItemOut, QuoteOut, QuotePatchIn, QuoteTotals
from app.services import activities, attachments, audit
from app.services import settings as settings_service
from app.services.common import get_or_404

log = logging.getLogger("app.quotes")

TEMPLATES_DIR = Path(__file__).resolve().parents[1] / "templates"
STATUSES = ("draft", "sent", "accepted", "rejected", "expired")
STATUS_AR = {
    "draft": "مسودة",
    "sent": "مُرسل",
    "accepted": "مقبول",
    "rejected": "مرفوض",
    "expired": "منتهي الصلاحية",
}
PLAN_AR = {
    "basic": "الخطة الأساسية",
    "professional": "الخطة المحترفة",
    "enterprise": "خطة المؤسسات",
    "trial": "تجربة مدفوعة 3 أشهر",
}
QUOTE_FIELDS = ("number", "status", "items_json", "totals_json", "meta_json", "pdf_path")

_env: Environment | None = None


def env() -> Environment:
    global _env
    if _env is None:
        _env = Environment(
            loader=FileSystemLoader(str(TEMPLATES_DIR)),
            autoescape=select_autoescape(["html"]),
            trim_blocks=True,
            lstrip_blocks=True,
        )
        _env.filters["money"] = lambda v: f"{float(v or 0):,.2f}"
        _env.filters["qty"] = lambda v: f"{float(v):g}"
    return _env


# --------------------------------------------------------------------------------------------------------
# Totals and numbering
# --------------------------------------------------------------------------------------------------------
def compute(
    items: list[QuoteItem], vat_rate: float, include_vat: bool
) -> tuple[list[QuoteItemOut], QuoteTotals]:
    lines = [
        QuoteItemOut(
            description=i.description,
            qty=i.qty,
            unit_price_sar=round(i.unit_price_sar, 2),
            line_total_sar=round(i.qty * i.unit_price_sar, 2),
        )
        for i in items
    ]
    subtotal = round(sum(line.line_total_sar for line in lines), 2)
    if include_vat:
        total = subtotal
        net = round(subtotal / (1 + vat_rate), 2) if vat_rate else subtotal
        vat = round(total - net, 2)
    else:
        net = subtotal
        vat = round(subtotal * vat_rate, 2)
        total = round(net + vat, 2)
    return lines, QuoteTotals(
        subtotal_sar=subtotal,
        net_sar=net,
        vat_rate=vat_rate,
        vat_sar=vat,
        total_sar=total,
        prices_include_vat=include_vat,
    )


def next_number(session: Session, year: int) -> str:
    prefix = f"Q-{year}-"
    highest = 0
    for number in session.scalars(select(Quote.number).where(Quote.number.like(prefix + "%"))):
        tail = number[len(prefix) :]
        if tail.isdigit():
            highest = max(highest, int(tail))
    return f"{prefix}{highest + 1:04d}"


def default_items(session: Session, deal: Deal) -> list[QuoteItem]:
    if not deal.value_sar:
        raise AppError("items_required", "أضف بنود العرض (لا توجد قيمة للصفقة)", 422)
    plan = deal.plan or ""
    if plan == "trial":
        return [
            QuoteItem(
                description=(
                    "تجربة مدفوعة لمنصة معمار — 3 أشهر (تُخصم من قيمة السنة الأولى عند توقيع العقد السنوي)"
                ),
                qty=3,
                unit_price_sar=round(deal.value_sar / 3, 2),
            )
        ]
    label = PLAN_AR.get(plan, "")
    description = f"اشتراك سنوي في منصة معمار — {label}" if label else deal.title
    return [QuoteItem(description=description, qty=1, unit_price_sar=deal.value_sar)]


# --------------------------------------------------------------------------------------------------------
# Output
# --------------------------------------------------------------------------------------------------------
def _meta(quote: Quote) -> dict[str, Any]:
    """Totals plus notes/validity: ``meta_json`` since migration 0002, ``totals_json`` in older rows."""

    return {**(quote.totals_json or {}), **(quote.meta_json or {})}


def to_out(session: Session, quote: Quote) -> QuoteOut:
    meta = _meta(quote)
    issued = date.fromisoformat(meta.get("issued_on") or quote.created_at.date().isoformat())
    valid_days = int(meta.get("valid_days") or 30)
    valid_until = date.fromisoformat(
        meta.get("valid_until") or (issued + timedelta(days=valid_days)).isoformat()
    )
    att_id = None
    if quote.pdf_path:
        att_id = session.scalar(
            select(Attachment.id).where(Attachment.stored_path == quote.pdf_path).limit(1)
        )
    totals = QuoteTotals(**{k: meta[k] for k in QuoteTotals.model_fields if k in meta})
    return QuoteOut(
        id=quote.id,
        deal_id=quote.deal_id,
        number=quote.number,
        status=quote.status,  # type: ignore[arg-type]
        is_expired=quote.status == "expired"
        or (quote.status in ("draft", "sent") and valid_until < riyadh_today()),
        items=[QuoteItemOut(**i) for i in (quote.items_json or [])],
        totals=totals,
        notes=meta.get("notes"),
        valid_days=valid_days,
        issued_on=issued,
        valid_until=valid_until,
        pdf_path=quote.pdf_path,
        pdf_attachment_id=att_id,
        created_at=quote.created_at,
        updated_at=quote.updated_at,
        created_by=quote.created_by,
    )


def _store(
    quote: Quote,
    items: list[QuoteItem],
    vat_rate: float,
    include_vat: bool,
    notes: str | None,
    valid_days: int,
    issued_on: date,
) -> None:
    lines, totals = compute(items, vat_rate, include_vat)
    quote.items_json = [line.model_dump() for line in lines]
    quote.totals_json = totals.model_dump()
    quote.meta_json = {
        "notes": (notes or "").strip() or None,
        "valid_days": valid_days,
        "issued_on": issued_on.isoformat(),
        "valid_until": (issued_on + timedelta(days=valid_days)).isoformat(),
    }


def _activity(session: Session, ctx: Ctx, quote: Quote, deal: Deal, summary: str) -> None:
    activities.log(
        session,
        kind="quote",
        actor_user_id=ctx.user_id,
        company_id=deal.company_id,
        contact_id=deal.primary_contact_id,
        deal_id=deal.id,
        summary=summary,
        payload={
            "quote_id": quote.id,
            "number": quote.number,
            "status": quote.status,
            "total_sar": (quote.totals_json or {}).get("total_sar"),
        },
        ref_table="quotes",
        ref_id=quote.id,
    )


# --------------------------------------------------------------------------------------------------------
# Writes
# --------------------------------------------------------------------------------------------------------
def create_quote(session: Session, ctx: Ctx, data: QuoteCreateIn) -> Quote:
    deal = session.get(Deal, data.deal_id)
    if deal is None:
        raise AppError("invalid_deal", "الصفقة غير موجودة", 422, {"deal_id": data.deal_id})
    items = list(data.items) or default_items(session, deal)
    issued = riyadh_today()
    quote = Quote(
        deal_id=deal.id,
        number=next_number(session, issued.year),
        status="draft",
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    _store(quote, items, data.vat_rate, data.prices_include_vat, data.notes, data.valid_days, issued)
    session.add(quote)
    session.flush()
    audit.record_ctx(
        session, ctx, "quote.create", "quote", quote.id, None, audit.snapshot(quote, QUOTE_FIELDS)
    )
    _activity(session, ctx, quote, deal, f"إنشاء عرض سعر {quote.number}")
    hub.publish_after_commit(session, "quote.created", {"id": quote.id, "deal_id": deal.id})
    return quote


def get_quote(session: Session, quote_id: str) -> Quote:
    return get_or_404(session, Quote, quote_id, "عرض السعر")


def update_quote(session: Session, ctx: Ctx, quote_id: str, data: QuotePatchIn) -> Quote:
    quote = get_quote(session, quote_id)
    if quote.status != "draft":
        raise AppError("quote_locked", "لا يمكن تعديل عرض سعر بعد إرساله؛ أعده إلى مسودة أولاً", 409)
    before = audit.snapshot(quote, QUOTE_FIELDS)
    meta = _meta(quote)
    changes = data.model_dump(exclude_unset=True)
    items = (
        data.items
        if data.items is not None
        else [
            QuoteItem(description=i["description"], qty=i["qty"], unit_price_sar=i["unit_price_sar"])
            for i in (quote.items_json or [])
        ]
    )
    vat_rate = (
        changes["vat_rate"] if changes.get("vat_rate") is not None else float(meta.get("vat_rate", 0.15))
    )
    include = (
        changes["prices_include_vat"]
        if changes.get("prices_include_vat") is not None
        else bool(meta.get("prices_include_vat", False))
    )
    notes = changes["notes"] if "notes" in changes else meta.get("notes")
    valid_days = (
        changes["valid_days"] if changes.get("valid_days") is not None else int(meta.get("valid_days", 30))
    )
    issued = date.fromisoformat(meta.get("issued_on") or riyadh_today().isoformat())
    _store(quote, items, vat_rate, include, notes, valid_days, issued)
    quote.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "quote.update", "quote", quote.id, before, audit.snapshot(quote, QUOTE_FIELDS)
    )
    hub.publish_after_commit(session, "quote.updated", {"id": quote.id, "deal_id": quote.deal_id})
    return quote


def set_status(session: Session, ctx: Ctx, quote_id: str, status: str) -> Quote:
    if status not in STATUSES:
        raise AppError("invalid_status", "حالة غير مدعومة", 422, {"allowed": list(STATUSES)})
    quote = get_quote(session, quote_id)
    if quote.status == status:
        return quote
    before = audit.snapshot(quote, QUOTE_FIELDS)
    quote.status = status
    quote.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "quote.status", "quote", quote.id, before, audit.snapshot(quote, QUOTE_FIELDS)
    )
    deal = session.get(Deal, quote.deal_id)
    if deal is not None:
        _activity(session, ctx, quote, deal, f"عرض السعر {quote.number}: {STATUS_AR[status]}")
    hub.publish_after_commit(session, "quote.updated", {"id": quote.id, "deal_id": quote.deal_id})
    return quote


# --------------------------------------------------------------------------------------------------------
# Rendering
# --------------------------------------------------------------------------------------------------------
def render_html(session: Session, quote: Quote) -> str:
    out = to_out(session, quote)
    deal = session.get(Deal, quote.deal_id)
    assert deal is not None
    company = session.get(Company, deal.company_id)
    contact: Contact | None = None
    if deal.primary_contact_id:
        contact = session.scalar(
            select(Contact)
            .options(selectinload(Contact.channels))
            .where(Contact.id == deal.primary_contact_id)
        )
    if contact is None and company is not None:
        contact = session.scalar(
            select(Contact)
            .options(selectinload(Contact.channels))
            .where(Contact.company_id == company.id)
            .order_by(Contact.is_decision_maker.desc(), Contact.created_at)
            .limit(1)
        )
    phone = None
    if contact is not None:
        ch = next((c for c in contact.channels if c.value_e164 and c.is_primary), None) or next(
            (c for c in contact.channels if c.value_e164), None
        )
        phone = ch.value_e164 if ch else None
    brand = settings_service.get_setting(session, "brand") or {}
    rate = out.totals.vat_rate * 100
    return (
        env()
        .get_template("quote.html")
        .render(
            quote=out,
            items=out.items,
            totals=out.totals,
            deal=deal,
            company=company,
            contact=contact,
            contact_phone=phone,
            brand=brand,
            plan_ar=PLAN_AR.get(deal.plan or ""),
            status_ar=STATUS_AR.get(out.status, out.status),
            vat_percent=f"{rate:g}",
        )
    )


def html_to_pdf(html: str) -> bytes:
    """Print ``html`` to A4 PDF with Playwright Chromium; 503 ``pdf_unavailable`` when it cannot run."""

    unavailable = (
        "تعذر إنشاء ملف PDF: متصفح Chromium غير مثبت أو لا يعمل. شغّل: uv run playwright install chromium"
    )
    try:
        from playwright.sync_api import Error as PlaywrightError
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        raise AppError("pdf_unavailable", unavailable, 503, {"error": "playwright package missing"}) from exc
    try:
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except PlaywrightError:  # headless shell missing: the full Chromium build in new-headless mode
                browser = pw.chromium.launch(headless=True, channel="chromium")
            try:
                page = browser.new_page()
                page.set_content(html, wait_until="load")
                return page.pdf(
                    format="A4",
                    print_background=True,
                    prefer_css_page_size=True,
                    margin={"top": "0", "bottom": "0", "left": "0", "right": "0"},
                )
            finally:
                browser.close()
    except PlaywrightError as exc:
        log.warning("quote PDF rendering failed: %s", exc)
        raise AppError("pdf_unavailable", unavailable, 503, {"error": str(exc)[:300]}) from exc
    except (OSError, RuntimeError) as exc:  # missing driver, sandbox issues, asyncio loop conflicts
        log.warning("quote PDF rendering failed: %s", exc)
        raise AppError("pdf_unavailable", unavailable, 503, {"error": str(exc)[:300]}) from exc


def render_pdf(session: Session, ctx: Ctx, quote_id: str) -> Attachment:
    quote = get_quote(session, quote_id)
    pdf = html_to_pdf(render_html(session, quote))
    rel = f"quotes/{quote.number}.pdf"
    target = attachments.root() / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + ".part")
    part.write_bytes(pdf)
    os.replace(part, target)
    before = audit.snapshot(quote, QUOTE_FIELDS)
    quote.pdf_path = rel
    quote.updated_by = ctx.user_id
    att = attachments.register_existing(
        session,
        ctx,
        "deal",
        quote.deal_id,
        rel,
        f"{quote.number}.pdf",
        "application/pdf",
        summary=f"ملف PDF لعرض السعر {quote.number}",
    )
    audit.record_change(
        session, ctx, "quote.pdf", "quote", quote.id, before, audit.snapshot(quote, QUOTE_FIELDS)
    )
    return att


def list_quotes(session: Session, deal_id: str | None = None) -> list[Quote]:
    stmt = select(Quote).order_by(Quote.created_at.desc(), Quote.id.desc())
    if deal_id:
        stmt = stmt.where(Quote.deal_id == deal_id)
    return list(session.scalars(stmt))
