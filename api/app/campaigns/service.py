"""Campaign lifecycle: draft -> audience -> plan -> render + pre-flight -> review -> launch -> running ->
paused / completed / aborted (SPEC section 6)."""

from __future__ import annotations

import random
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.campaigns import audience, effects, preflight, scheduler
from app.campaigns.policy import (
    Policy,
    account_cap,
    account_cap_today,
    load_policy,
    sends_on_day,
    sends_today,
)
from app.campaigns.render import build_context, plain_context, protected_values, render_text
from app.campaigns.sequences import pick_variant
from app.campaigns.templates import brand
from app.core.deps import Ctx
from app.core.errors import AppError, conflict, not_found
from app.core.time import ensure_utc, now_utc
from app.db.session import read_session
from app.models.campaigns import Campaign, CampaignRecipient, ScheduledSend, Template, TemplateVariant
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.whatsapp import Message, WaAccount
from app.services import audit
from app.services.notifications import notify
from app.wa import hooks
from app.wa.db import async_write_session, run_read
from app.wa.state import failures

CAMPAIGN_FIELDS = (
    "name",
    "status",
    "template_id",
    "personalization_mode",
    "approval_mode",
    "window_start",
    "window_end",
    "business_hours_json",
    "wa_account_ids_json",
    "daily_cap",
    "min_gap_seconds",
    "jitter_pct",
    "no_links_first",
    "dedupe_days",
)
EDITABLE = ("draft", "review")
SETTINGS_KEYS = (
    "template_id",
    "personalization_mode",
    "approval_mode",
    "window_start",
    "window_end",
    "business_hours_json",
    "daily_cap",
    "min_gap_seconds",
    "jitter_pct",
    "no_links_first",
    "dedupe_days",
)


# --------------------------------------------------------------------------------------------------------
# Basics
# --------------------------------------------------------------------------------------------------------
def get_campaign(session: Session, campaign_id: str) -> Campaign:
    c = session.get(Campaign, campaign_id)
    if c is None:
        raise not_found("الحملة", {"id": campaign_id})
    return c


def _require_editable(c: Campaign) -> None:
    if c.status not in EDITABLE:
        raise conflict("campaign_locked", "لا يمكن تعديل حملة بعد إطلاقها", {"status": c.status})


def campaign_dict(session: Session, c: Campaign) -> dict[str, Any]:
    template = session.get(Template, c.template_id) if c.template_id else None
    return {
        "id": c.id,
        "name": c.name,
        "status": c.status,
        "audience_filter_json": c.audience_filter_json,
        "template_id": c.template_id,
        "template_name": template.name if template else None,
        "personalization_mode": c.personalization_mode,
        "approval_mode": c.approval_mode,
        "window_start": c.window_start,
        "window_end": c.window_end,
        "business_hours_json": c.business_hours_json,
        "wa_account_ids": list(c.wa_account_ids_json or []),
        "daily_cap": c.daily_cap,
        "min_gap_seconds": c.min_gap_seconds,
        "jitter_pct": c.jitter_pct,
        "no_links_first": c.no_links_first,
        "dedupe_days": c.dedupe_days,
        "seed": c.seed,
        "launched_at": c.launched_at,
        "launched_by": c.launched_by,
        "stats_json": c.stats_json or {},
        "counts": effects.recipient_counts(session, c.id),
        "created_at": c.created_at,
        "updated_at": c.updated_at,
        "created_by": c.created_by,
    }


def _check_refs(session: Session, data: dict[str, Any]) -> None:
    if data.get("template_id") and session.get(Template, data["template_id"]) is None:
        raise AppError("invalid_template", "القالب غير موجود", 422, {"template_id": data["template_id"]})
    for account_id in data.get("wa_account_ids") or []:
        if session.get(WaAccount, account_id) is None:
            raise AppError("invalid_account", "حساب واتساب غير موجود", 422, {"account_id": account_id})
    ws, we = data.get("window_start"), data.get("window_end")
    if ws and we and ensure_utc(we) <= ensure_utc(ws):
        raise AppError("invalid_window", "نهاية النافذة يجب أن تكون بعد بدايتها", 422)


def list_campaigns(
    session: Session, status: list[str] | None, page: int, page_size: int
) -> tuple[list[Campaign], int]:
    stmt = select(Campaign)
    if status:
        stmt = stmt.where(Campaign.status.in_(status))
    total = int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = list(
        session.scalars(
            stmt.order_by(Campaign.created_at.desc(), Campaign.id)
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
    )
    return rows, total


def create_campaign(session: Session, ctx: Ctx, data: dict[str, Any]) -> Campaign:
    _check_refs(session, data)
    c = Campaign(
        name=data["name"],
        status="draft",
        template_id=data.get("template_id"),
        personalization_mode=str(data.get("personalization_mode") or "variables"),
        approval_mode=str(data.get("approval_mode") or "review_all"),
        window_start=data.get("window_start"),
        window_end=data.get("window_end"),
        business_hours_json=data.get("business_hours_json"),
        wa_account_ids_json=list(data.get("wa_account_ids") or []),
        daily_cap=data.get("daily_cap"),
        min_gap_seconds=data.get("min_gap_seconds"),
        jitter_pct=data.get("jitter_pct"),
        no_links_first=data.get("no_links_first", True),
        dedupe_days=data.get("dedupe_days"),
        seed=random.SystemRandom().randrange(1, 2**31 - 1),
        stats_json={},
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(c)
    session.flush()
    audit.record_ctx(
        session, ctx, "campaign.create", "campaign", c.id, None, audit.snapshot(c, CAMPAIGN_FIELDS)
    )
    return c


def update_campaign(session: Session, ctx: Ctx, campaign_id: str, data: dict[str, Any]) -> Campaign:
    c = get_campaign(session, campaign_id)
    before = audit.snapshot(c, CAMPAIGN_FIELDS)
    if set(data) - {"name"}:
        _require_editable(c)
    _check_refs(session, data)
    if data.get("name"):
        c.name = data["name"]
    for key in SETTINGS_KEYS:
        if key in data:
            value = data[key]
            if key in ("personalization_mode", "approval_mode") and value is not None:
                value = str(value)
            if key == "no_links_first" and value is None:
                continue
            setattr(c, key, value)
    if "wa_account_ids" in data and data["wa_account_ids"] is not None:
        c.wa_account_ids_json = list(data["wa_account_ids"])
    c.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "campaign.update", "campaign", c.id, before, audit.snapshot(c, CAMPAIGN_FIELDS)
    )
    return c


DELETABLE = ("draft", "review", "aborted", "completed")


def delete_campaign(session: Session, ctx: Ctx, campaign_id: str) -> None:
    """Any role, but only before launch or once finished: a running, paused or
    scheduled campaign must be aborted first. Sent messages stay in the inbox (``campaign_id`` is cleared)."""

    c = get_campaign(session, campaign_id)
    if c.status not in DELETABLE:
        raise conflict(
            "campaign_active",
            "لا يمكن حذف حملة قيد التشغيل أو متوقفة مؤقتاً؛ ألغِها نهائياً أولاً",
            {"status": c.status},
        )
    sent = session.scalar(select(func.count(Message.id)).where(Message.campaign_id == c.id)) or 0
    audit.record_ctx(
        session,
        ctx,
        "campaign.delete",
        "campaign",
        c.id,
        {**audit.snapshot(c, CAMPAIGN_FIELDS), "messages": sent},
        None,
    )
    session.delete(c)


# --------------------------------------------------------------------------------------------------------
# Audience
# --------------------------------------------------------------------------------------------------------
def set_audience(session: Session, ctx: Ctx, campaign_id: str, flt: dict[str, Any]) -> dict[str, Any]:
    c = get_campaign(session, campaign_id)
    _require_editable(c)
    policy = load_policy(session, c)
    company_ids = audience.company_ids_for(session, flt, ctx.user_id)
    result = audience.build_recipients(session, c, company_ids, policy.dedupe_days)
    c.audience_filter_json = flt
    c.status = "draft"
    c.updated_by = ctx.user_id
    effects.bump_stats(c, audience=result)
    audit.record_ctx(session, ctx, "campaign.audience", "campaign", c.id, None, result)
    effects.publish_progress(session, c.id)
    return result


# --------------------------------------------------------------------------------------------------------
# Planning
# --------------------------------------------------------------------------------------------------------
def campaign_accounts(session: Session, c: Campaign) -> list[WaAccount]:
    ids = [str(a) for a in (c.wa_account_ids_json or [])]
    if ids:
        rows = {a.id: a for a in session.scalars(select(WaAccount).where(WaAccount.id.in_(ids)))}
        return [rows[i] for i in ids if i in rows]
    default = session.scalars(select(WaAccount).where(WaAccount.is_default.is_(True)).limit(1)).first()
    if default is not None:
        return [default]
    return list(session.scalars(select(WaAccount).order_by(WaAccount.created_at).limit(1)))


def account_infos(
    session: Session,
    accounts: list[WaAccount],
    policy: Policy,
    window_start: datetime,
    window_end: datetime,
    exclude_campaign_id: str | None,
    now: datetime,
) -> list[scheduler.AccountInfo]:
    tz = policy.tz
    infos = []
    for a in accounts:
        stmt = select(ScheduledSend.send_at, ScheduledSend.recipient_id).where(
            ScheduledSend.wa_account_id == a.id,
            ScheduledSend.status.in_(effects.OPEN_SENDS),
            ScheduledSend.send_at >= now - timedelta(days=1),
        )
        reserved: list[datetime] = []
        used: dict[Any, int] = {}
        own = set()
        if exclude_campaign_id:
            own = set(
                session.scalars(
                    select(CampaignRecipient.id).where(CampaignRecipient.campaign_id == exclude_campaign_id)
                )
            )
        for send_at, recipient_id in session.execute(stmt).all():
            if recipient_id in own:
                continue
            reserved.append(send_at)
            day = ensure_utc(send_at).astimezone(tz).date()
            used[day] = used.get(day, 0) + 1
        today = ensure_utc(now).astimezone(tz).date()
        used[today] = used.get(today, 0) + sends_on_day(session, a.id, today, tz)
        infos.append(
            scheduler.AccountInfo(
                id=a.id,
                cap_for_day=lambda d, a=a: account_cap(policy, a, d),
                used=used,
                reserved=reserved,
            )
        )
    return infos


def _window_error(exc: scheduler.WindowTooSmall) -> AppError:
    return AppError(
        "window_too_small",
        "النافذة الزمنية لا تتسع لعدد المستلمين وفق سياسة الإرسال الآمن",
        409,
        {
            "needed": exc.needed,
            "capacity": exc.capacity,
            "suggested_window_end": exc.suggested_end.isoformat() if exc.suggested_end else None,
        },
    )


def _plan_recipients(
    session: Session,
    c: Campaign,
    recipients: list[CampaignRecipient],
    accounts: list[WaAccount],
    policy: Policy,
    window_start: datetime,
    window_end: datetime,
    now: datetime,
) -> list[tuple[str, datetime]]:
    infos = account_infos(session, accounts, policy, window_start, window_end, c.id, now)
    try:
        slots = scheduler.plan(
            len(recipients),
            infos,
            window_start,
            window_end,
            policy.business_hours,
            policy.min_gap_seconds,
            policy.jitter_pct,
            c.seed,
            policy.campaign_daily_cap,
        )
    except scheduler.WindowTooSmall as exc:
        raise _window_error(exc) from exc
    order = sorted(recipients, key=lambda r: r.id)
    random.Random(f"{c.seed}:order").shuffle(order)
    for r, (account_id, send_at) in zip(order, slots, strict=True):
        r.send_at = send_at
        pf = dict(r.preflight_json or {})
        pf["planned_account_id"] = account_id
        r.preflight_json = pf
    return slots


def plan_campaign(
    session: Session, ctx: Ctx, campaign_id: str, overrides: dict[str, Any], now: datetime | None = None
) -> dict[str, Any]:
    c = get_campaign(session, campaign_id)
    _require_editable(c)
    if overrides:
        update_campaign(session, ctx, c.id, overrides)
    now = now or now_utc()
    if not c.window_end:
        raise AppError("invalid_window", "حدد نهاية النافذة الزمنية", 422)
    window_start = max(ensure_utc(c.window_start), now) if c.window_start else now
    window_end = ensure_utc(c.window_end)
    if window_end <= window_start:
        raise AppError("invalid_window", "نهاية النافذة يجب أن تكون بعد بدايتها وبعد الآن", 422)
    accounts = campaign_accounts(session, c)
    if not accounts:
        raise conflict("no_accounts", "أضف حساب واتساب أولاً")
    policy = load_policy(session, c)
    recipients = list(
        session.scalars(
            select(CampaignRecipient).where(
                CampaignRecipient.campaign_id == c.id, CampaignRecipient.status.in_(("pending", "approved"))
            )
        )
    )
    if not recipients:
        raise conflict("no_recipients", "لا يوجد مستلمون؛ حدد الجمهور أولاً")
    slots = _plan_recipients(session, c, recipients, accounts, policy, window_start, window_end, now)
    cap = scheduler.capacity(
        window_start,
        window_end,
        policy.business_hours,
        account_infos(session, accounts, policy, window_start, window_end, c.id, now),
        policy.min_gap_seconds,
        policy.campaign_daily_cap,
    )
    tl = scheduler.timeline(slots, policy.business_hours.get("timezone") or "Asia/Riyadh")
    result = {
        "planned": len(slots),
        "capacity": cap,
        "window_start": window_start,
        "window_end": window_end,
        "first_send_at": slots[0][1] if slots else None,
        "last_send_at": slots[-1][1] if slots else None,
        "min_gap_seconds": policy.min_gap_seconds,
        "jitter_pct": policy.jitter_pct,
        "buckets": {"hours": tl["hours"], "days": tl["days"]},
        "accounts": tl["accounts"],
    }
    effects.bump_stats(
        c,
        plan={
            "planned_at": now.isoformat(),
            "planned": len(slots),
            "capacity": cap,
            "first_send_at": result["first_send_at"].isoformat() if slots else None,
            "last_send_at": result["last_send_at"].isoformat() if slots else None,
            "buckets": audit.jsonable(result["buckets"]),
            "accounts": audit.jsonable(result["accounts"]),
        },
    )
    c.updated_by = ctx.user_id
    audit.record_ctx(
        session, ctx, "campaign.plan", "campaign", c.id, None, {"planned": len(slots), "capacity": cap}
    )
    return result


# --------------------------------------------------------------------------------------------------------
# Rendering and review
# --------------------------------------------------------------------------------------------------------
def _render_targets(session: Session, campaign_id: str) -> list[str]:
    c = get_campaign(session, campaign_id)
    _require_editable(c)
    if not c.template_id or session.get(Template, c.template_id) is None:
        raise conflict("no_template", "اختر قالباً للحملة أولاً")
    ids = list(
        session.scalars(
            select(CampaignRecipient.id)
            .where(
                CampaignRecipient.campaign_id == c.id, CampaignRecipient.status.in_(("pending", "approved"))
            )
            .order_by(CampaignRecipient.id)
        )
    )
    if not ids:
        raise conflict("no_recipients", "لا يوجد مستلمون؛ حدد الجمهور أولاً")
    return ids


async def compose_recipient(campaign_id: str, recipient_id: str) -> dict[str, Any] | None:
    """Phase 1, without the write lock: variant, AI hook sentence, rendered text and proofreading.

    The AI hooks may take seconds per recipient; other writers must not wait for them."""

    with read_session() as s:
        c = s.get(Campaign, campaign_id)
        r = s.get(CampaignRecipient, recipient_id)
        if c is None or r is None or r.status not in ("pending", "approved"):
            return None
        template = s.get(Template, c.template_id) if c.template_id else None
        if template is None:
            raise conflict("no_template", "اختر قالباً للحملة أولاً")
        company = s.get(Company, r.company_id) if r.company_id else None
        contact = s.get(Contact, r.contact_id) if r.contact_id else None
        seed = f"{c.seed}:{r.id}"
        variant = pick_variant(s, template.id, seed)
        context = build_context(company, contact, brand(s), "")
        ai_hook = ""
        hook_meta: dict[str, Any] | None = None
        if preflight.ai_required(c, template) and company is not None:
            detail = await hooks.write_hook_detail(s, company, contact, plain_context(context))
            if detail is not None:
                ai_hook = detail["sentence"] or ""
                # the job and its flags stay with the recipient: why a hook was used or dropped
                hook_meta = {
                    "job_id": detail.get("job_id"),
                    "flags": detail.get("flags") or [],
                    "dropped": bool(detail.get("dropped")),
                    "drop_flags": detail.get("drop_flags") or [],
                }
        context["ai_hook"] = ai_hook
        result = render_text(variant.body if variant else template.body, context, seed)
        draft = {
            "template_id": template.id,
            "variant_id": variant.id if variant else None,
            "variant_label": variant.label if variant else None,
            "seed": seed,
            "text": result.text,
            "ai_hook": ai_hook,
            "ai_hook_meta": hook_meta,
            "missing_variables": result.missing_variables,
            "errors": result.errors,
        }
        protected = protected_values(context, result.text)
    draft["proofread"] = (
        await preflight.proofread_written_part(result.text, ai_hook, protected)
        if result.text and not result.missing_variables
        else None
    )
    return draft


def store_recipient(
    session: Session, c: Campaign, r: CampaignRecipient, policy: Policy, draft: dict[str, Any]
) -> str:
    """Phase 2, in a short write transaction: store the text and its traffic light."""

    template = session.get(Template, draft["template_id"])
    previous_text = r.rendered_text
    r.rendered_text = draft["text"]
    r.ai_hook = draft["ai_hook"] or None
    r.variant_id = draft["variant_id"]
    render_meta = {
        "template_id": draft["template_id"],
        "variant_id": draft["variant_id"],
        "variant_label": draft["variant_label"],
        "seed": draft["seed"],
        "missing_variables": draft["missing_variables"],
        "errors": draft["errors"],
        "rendered_at": now_utc().isoformat(),
        "edited": False,
    }
    if draft.get("ai_hook_meta"):
        render_meta["ai_hook"] = draft["ai_hook_meta"]
    pf = preflight.build_preflight(
        session,
        c,
        r,
        policy,
        template=template,
        missing_variables=draft["missing_variables"],
        render_errors=draft["errors"],
        proofread_result=draft["proofread"],
        hook_meta=draft.get("ai_hook_meta") or {},
    )
    pf["render"] = render_meta  # campaign_recipients has no rendered_from_json column
    r.preflight_json = pf
    color = pf["color"]
    if r.status == "approved" and (r.rendered_text != previous_text or color == "red"):
        r.status = "pending"
    if c.approval_mode == "review_flagged" and color == "green" and r.status == "pending":
        r.status = "approved"
    return color


async def render_campaign(campaign_id: str, ctx: Ctx) -> dict[str, Any]:
    """Render and pre-flight every pending/approved recipient, one short write transaction each."""

    ids = await run_read(_render_targets, campaign_id)
    colors = {"green": 0, "yellow": 0, "red": 0}
    for rid in ids:
        draft = await compose_recipient(campaign_id, rid)
        if draft is None:
            continue
        async with async_write_session() as s:
            c = get_campaign(s, campaign_id)
            r = s.get(CampaignRecipient, rid)
            if r is None or r.status not in ("pending", "approved"):
                continue
            colors[store_recipient(s, c, r, load_policy(s, c), draft)] += 1
    async with async_write_session() as s:
        c = get_campaign(s, campaign_id)
        if c.status == "draft":
            c.status = "review"
        c.updated_by = ctx.user_id
        counts = effects.recipient_counts(s, c.id)
        effects.bump_stats(c, render={"rendered_at": now_utc().isoformat(), **colors})
        audit.record_ctx(s, ctx, "campaign.render", "campaign", c.id, None, colors)
        effects.publish_progress(s, c.id)
    return {
        "rendered": sum(colors.values()),
        **colors,
        "approved": counts.get("approved", 0),
        "counts": counts,
    }


def recipient_dict(session: Session, r: CampaignRecipient) -> dict[str, Any]:
    company = session.get(Company, r.company_id) if r.company_id else None
    contact = session.get(Contact, r.contact_id) if r.contact_id else None
    channel = session.get(ContactChannel, r.contact_channel_id) if r.contact_channel_id else None
    variant = session.get(TemplateVariant, r.variant_id) if r.variant_id else None
    message = session.get(Message, r.message_id) if r.message_id else None
    pf = r.preflight_json or {}
    return {
        "id": r.id,
        "campaign_id": r.campaign_id,
        "company_id": r.company_id,
        "company_name": company.name if company else None,
        "contact_id": r.contact_id,
        "contact_name": contact.full_name if contact else None,
        "channel_id": r.contact_channel_id,
        "phone": channel.value_e164 if channel else None,
        "wa_exists": channel.wa_exists if channel else None,
        "variant_id": r.variant_id,
        "variant_label": variant.label if variant else None,
        "rendered_text": r.rendered_text,
        "ai_hook": r.ai_hook,
        "preflight": pf,
        "color": pf.get("color"),
        "status": r.status,
        "send_at": r.send_at,
        "planned_account_id": pf.get("planned_account_id"),
        "render": pf.get("render"),
        "message_id": r.message_id,
        "message_status": message.status if message else None,
        "updated_at": r.updated_at,
    }


def first_replies(session: Session, rows: list[CampaignRecipient]) -> dict[str, tuple[str | None, datetime]]:
    """recipient id -> (text, time) of the first inbound message after its send (one query per page)."""

    sent = {
        m.id: m
        for m in session.scalars(
            select(Message).where(Message.id.in_([r.message_id for r in rows if r.message_id]))
        )
    }
    if not sent:
        return {}
    conv_ids = {m.conversation_id for m in sent.values()}
    first_at = min(ensure_utc(m.occurred_at) for m in sent.values())
    inbound = list(
        session.scalars(
            select(Message)
            .where(
                Message.conversation_id.in_(conv_ids),
                Message.direction.in_(("inbound", "in")),
                Message.occurred_at > first_at,
            )
            .order_by(Message.occurred_at, Message.id)
        )
    )
    out: dict[str, tuple[str | None, datetime]] = {}
    for r in rows:
        m = sent.get(r.message_id or "")
        if m is None:
            continue
        at = ensure_utc(m.occurred_at)
        reply = next(
            (i for i in inbound if i.conversation_id == m.conversation_id and ensure_utc(i.occurred_at) > at),
            None,
        )
        if reply is not None:
            raw = reply.raw_json if isinstance(reply.raw_json, dict) else {}
            text = (reply.body or "").strip() or (raw.get("transcript") or "").strip() or None
            out[r.id] = (text, reply.occurred_at)
    return out


def list_recipients(
    session: Session,
    campaign_id: str,
    status: list[str] | None,
    color: list[str] | None,
    page: int,
    page_size: int,
) -> tuple[list[dict[str, Any]], int, dict[str, int]]:
    get_campaign(session, campaign_id)
    rows = list(
        session.scalars(
            select(CampaignRecipient)
            .where(CampaignRecipient.campaign_id == campaign_id)
            .order_by(CampaignRecipient.send_at.is_(None), CampaignRecipient.send_at, CampaignRecipient.id)
        )
    )
    by_color: dict[str, int] = {}
    for r in rows:
        key = (r.preflight_json or {}).get("color") or "none"
        by_color[key] = by_color.get(key, 0) + 1
    if status:
        rows = [r for r in rows if r.status in status]
    if color:
        rows = [r for r in rows if (r.preflight_json or {}).get("color") in color]
    total = len(rows)
    page_rows = rows[(page - 1) * page_size : page * page_size]
    replies = first_replies(session, page_rows)
    items = []
    for r in page_rows:
        item = recipient_dict(session, r)
        text, at = replies.get(r.id, (None, None))
        item["reply_text"] = text
        item["replied_at"] = at
        items.append(item)
    return items, total, by_color


def _recipient_protected(session: Session, recipient_id: str, text: str) -> list[str]:
    """The data values of a recipient (company / contact / sender) that appear in ``text``."""

    r = session.get(CampaignRecipient, recipient_id)
    if r is None:
        return []
    company = session.get(Company, r.company_id) if r.company_id else None
    contact = session.get(Contact, r.contact_id) if r.contact_id else None
    return protected_values(build_context(company, contact, brand(session), ""), text)


async def patch_recipient(
    campaign_id: str, recipient_id: str, data: dict[str, Any], ctx: Ctx
) -> dict[str, Any]:
    new_text = data["rendered_text"].strip() if data.get("rendered_text") is not None else None
    # the operator's own text is proofread whole (outside the write lock); the recipient's data values stay as
    # they are
    proof = None
    if new_text:
        protected = await run_read(_recipient_protected, recipient_id, new_text)
        proof = await preflight.proofread_unlocked(new_text, protected)
    async with async_write_session() as s:
        c = get_campaign(s, campaign_id)
        r = s.get(CampaignRecipient, recipient_id)
        if r is None or r.campaign_id != c.id:
            raise not_found("المستلم", {"id": recipient_id})
        status = data.get("status")
        before = {"status": r.status, "rendered_text": r.rendered_text}
        if data.get("rendered_text") is not None:
            _require_editable(c)
            if r.status not in ("pending", "approved", "excluded"):
                raise conflict("recipient_locked", "لا يمكن تعديل نص رسالة مجدولة أو مرسلة")
            r.rendered_text = new_text
            meta = dict((r.preflight_json or {}).get("render") or {})
            meta.update({"edited": True, "edited_by": ctx.user_id, "edited_at": now_utc().isoformat()})
            pf = dict(r.preflight_json or {})
            pf["render"] = meta
            r.preflight_json = pf
            policy = load_policy(s, c)
            template = s.get(Template, c.template_id) if c.template_id else None
            r.preflight_json = preflight.build_preflight(
                s, c, r, policy, template=template, proofread_result=proof
            )
            if r.status == "approved":
                r.status = "pending"
        if status == "approved":
            _require_editable(c)
            if r.status not in ("pending", "approved", "excluded"):
                raise conflict("recipient_locked", "حالة المستلم لا تسمح بالاعتماد", {"status": r.status})
            if not r.rendered_text:
                raise conflict("not_rendered", "ولّد النص قبل الاعتماد")
            if r.status == "excluded" or not r.preflight_json or "stage" in (r.preflight_json or {}):
                policy = load_policy(s, c)
                r.preflight_json = preflight.sync_preflight(s, c, r, policy)
            if (r.preflight_json or {}).get("color") == "red":
                raise conflict(
                    "preflight_red", "لا يمكن اعتماد مستلم بإشارة حمراء", r.preflight_json.get("reasons")
                )
            r.status = "approved"
        elif status == "excluded":
            if r.status in ("sent", "delivered", "read", "replied", "opted_out", "failed"):
                raise conflict("recipient_locked", "الرسالة أُرسلت بالفعل", {"status": r.status})
            effects.cancel_recipient_sends(s, [r.id], "excluded")
            r.status = "excluded"
            pf = dict(r.preflight_json or {})
            pf["excluded_reason"] = pf.get("excluded_reason") or "manual"
            r.preflight_json = pf
        elif status == "pending":
            _require_editable(c)
            if r.status in ("approved", "excluded"):
                r.status = "pending"
        audit.record_change(
            s,
            ctx,
            "campaign.recipient_update",
            "campaign",
            c.id,
            {"recipient_id": r.id, **before},
            {"recipient_id": r.id, "status": r.status, "rendered_text": r.rendered_text},
        )
        effects.publish_progress(s, c.id)
        s.flush()
        return recipient_dict(s, r)


def approve_all_green(session: Session, ctx: Ctx, campaign_id: str) -> dict[str, Any]:
    c = get_campaign(session, campaign_id)
    _require_editable(c)
    count = 0
    for r in session.scalars(
        select(CampaignRecipient).where(
            CampaignRecipient.campaign_id == c.id, CampaignRecipient.status == "pending"
        )
    ):
        if (r.preflight_json or {}).get("color") == "green" and r.rendered_text:
            r.status = "approved"
            count += 1
    audit.record_ctx(session, ctx, "campaign.approve_green", "campaign", c.id, None, {"approved": count})
    effects.publish_progress(session, c.id)
    return {"approved": count, "counts": effects.recipient_counts(session, c.id)}


# --------------------------------------------------------------------------------------------------------
# Launch and control
# --------------------------------------------------------------------------------------------------------
def launch(session: Session, ctx: Ctx, campaign_id: str, now: datetime | None = None) -> Campaign:
    c = get_campaign(session, campaign_id)
    _require_editable(c)
    now = now or now_utc()
    recipients = list(session.scalars(select(CampaignRecipient).where(CampaignRecipient.campaign_id == c.id)))
    pending = [r for r in recipients if r.status == "pending"]
    if pending:
        raise conflict("pending_recipients", "راجع كل المستلمين قبل الإطلاق", {"pending": len(pending)})
    approved = [r for r in recipients if r.status == "approved"]
    if not approved:
        raise conflict("no_recipients", "لا يوجد مستلمون معتمدون")
    red = [r.id for r in approved if (r.preflight_json or {}).get("color") == "red" or not r.rendered_text]
    if red:
        raise conflict("preflight_red", "يوجد مستلمون معتمدون بإشارة حمراء", {"recipients": red})
    accounts = campaign_accounts(session, c)
    connected = [a for a in accounts if a.status == "connected"]
    if not connected:
        raise conflict("no_connected_account", "لا يوجد حساب واتساب متصل لهذه الحملة")
    account_ids = {a.id for a in accounts}
    stale = [
        r
        for r in approved
        if r.send_at is None
        or ensure_utc(r.send_at) < now - timedelta(seconds=60)
        or (r.preflight_json or {}).get("planned_account_id") not in account_ids
    ]
    if stale:
        if not c.window_end or ensure_utc(c.window_end) <= now:
            raise conflict("plan_stale", "الجدول الزمني قديم؛ حدد نافذة جديدة وأعد التخطيط")
        policy = load_policy(session, c)
        window_start = max(ensure_utc(c.window_start), now) if c.window_start else now
        _plan_recipients(session, c, approved, accounts, policy, window_start, ensure_utc(c.window_end), now)
    for r in approved:
        session.add(
            ScheduledSend(
                recipient_id=r.id,
                wa_account_id=(r.preflight_json or {}).get("planned_account_id") or connected[0].id,
                send_at=r.send_at,
                status="scheduled",
                attempts=0,
            )
        )
        r.status = "scheduled"
    c.status = "running"
    c.launched_at = now
    c.launched_by = ctx.user_id
    c.updated_by = ctx.user_id
    effects.bump_stats(c, launched_count=len(approved), pause_reason=None, pause_reason_ar=None)
    notify(
        session,
        None,
        "campaign.launched",
        f"بدأت الحملة: {c.name}",
        f"{len(approved)} رسالة مجدولة",
        f"/campaigns/{c.id}",
    )
    audit.record_ctx(session, ctx, "campaign.launch", "campaign", c.id, None, {"scheduled": len(approved)})
    effects.publish_progress(session, c.id)
    return c


def pause(session: Session, ctx: Ctx, campaign_id: str) -> Campaign:
    c = get_campaign(session, campaign_id)
    if c.status != "running":
        raise conflict("invalid_state", "الحملة ليست قيد التشغيل", {"status": c.status})
    effects.pause_campaign(session, c, "manual", actor_user_id=ctx.user_id)
    audit.record_ctx(
        session, ctx, "campaign.pause", "campaign", c.id, {"status": "running"}, {"status": "paused"}
    )
    return c


def replan_overdue(session: Session, c: Campaign, now: datetime, late_seconds: float = 0) -> int:
    """Move this campaign's overdue scheduled sends forward from ``now`` (per account, keeping the gap)."""

    policy = load_policy(session, c)
    rows = list(
        session.scalars(
            select(ScheduledSend)
            .join(CampaignRecipient, CampaignRecipient.id == ScheduledSend.recipient_id)
            .where(
                CampaignRecipient.campaign_id == c.id,
                ScheduledSend.status.in_(effects.SCHEDULED),
                ScheduledSend.send_at < now - timedelta(seconds=late_seconds),
            )
            .order_by(ScheduledSend.send_at)
        )
    )
    by_account: dict[str | None, list[ScheduledSend]] = {}
    for ss in rows:
        by_account.setdefault(ss.wa_account_id, []).append(ss)
    rng = random.Random(f"{c.seed}:replan:{now.isoformat()}")
    for account_id, sends in by_account.items():
        ids = {ss.id for ss in sends}
        obstacles = [
            t
            for ss_id, t in session.execute(
                select(ScheduledSend.id, ScheduledSend.send_at).where(
                    ScheduledSend.wa_account_id == account_id,
                    ScheduledSend.status.in_(effects.OPEN_SENDS),
                    ScheduledSend.send_at >= now,
                )
            ).all()
            if ss_id not in ids
        ]
        times = scheduler.respread(
            len(sends), now, policy.business_hours, policy.min_gap_seconds, policy.jitter_pct, rng, obstacles
        )
        for ss, t in zip(sends, times, strict=True):
            ss.send_at = t
            if ss.recipient_id:
                r = session.get(CampaignRecipient, ss.recipient_id)
                if r is not None:
                    r.send_at = t
    return len(rows)


def resume(session: Session, ctx: Ctx, campaign_id: str, now: datetime | None = None) -> dict[str, Any]:
    c = get_campaign(session, campaign_id)
    if c.status != "paused":
        raise conflict("invalid_state", "الحملة ليست متوقفة مؤقتاً", {"status": c.status})
    now = now or now_utc()
    moved = replan_overdue(session, c, now)
    for account_id in effects.campaign_account_ids(session, c):
        failures.reset(account_id)
    c.status = "running"
    c.updated_by = ctx.user_id
    effects.bump_stats(c, pause_reason=None, pause_reason_ar=None, pause_detail=None, consecutive_failures=0)
    audit.record_ctx(
        session, ctx, "campaign.resume", "campaign", c.id, {"status": "paused"}, {"status": "running"}
    )
    effects.publish_progress(session, c.id)
    return {"campaign": c, "replanned": moved}


def abort(session: Session, ctx: Ctx, campaign_id: str) -> Campaign:
    c = get_campaign(session, campaign_id)
    if c.status in ("completed", "aborted"):
        raise conflict("invalid_state", "الحملة منتهية بالفعل", {"status": c.status})
    recipients = list(session.scalars(select(CampaignRecipient).where(CampaignRecipient.campaign_id == c.id)))
    effects.cancel_recipient_sends(session, [r.id for r in recipients], "aborted")
    for r in recipients:
        if r.status in ("pending", "approved", "scheduled"):
            r.status = "skipped"
    previous = c.status
    c.status = "aborted"
    c.updated_by = ctx.user_id
    effects.bump_stats(c, aborted_at=now_utc().isoformat())
    audit.record_ctx(
        session, ctx, "campaign.abort", "campaign", c.id, {"status": previous}, {"status": "aborted"}
    )
    effects.publish_progress(session, c.id)
    return c


def complete_if_done(session: Session, c: Campaign) -> bool:
    if c.status != "running" or effects.remaining_sends(session, c.id):
        return False
    c.status = "completed"
    effects.bump_stats(c, completed_at=now_utc().isoformat())
    counts = effects.recipient_counts(session, c.id)
    sent = sum(counts.get(s, 0) for s in ("sent", "delivered", "read", "replied", "opted_out"))
    notify(
        session,
        None,
        "campaign.completed",
        f"اكتملت الحملة: {c.name}",
        f"أُرسلت {sent} رسالة",
        f"/campaigns/{c.id}",
    )
    from app.integrations.events import emit

    emit(
        session,
        "campaign.completed",
        {"campaign_id": c.id, "name": c.name, "sent": sent, "counts": counts},
    )
    effects.publish_progress(session, c.id)
    return True


# --------------------------------------------------------------------------------------------------------
# Monitor and results
# --------------------------------------------------------------------------------------------------------
def _local_hour(t: datetime, policy: Policy) -> str:
    return ensure_utc(t).astimezone(policy.tz).replace(minute=0, second=0, microsecond=0).isoformat()


def monitor(session: Session, campaign_id: str, now: datetime | None = None) -> dict[str, Any]:
    c = get_campaign(session, campaign_id)
    policy = load_policy(session, c)
    now = now or now_utc()
    next_rows = session.execute(
        select(ScheduledSend, CampaignRecipient)
        .join(CampaignRecipient, CampaignRecipient.id == ScheduledSend.recipient_id)
        .where(CampaignRecipient.campaign_id == c.id, ScheduledSend.status.in_(effects.OPEN_SENDS))
        .order_by(ScheduledSend.send_at)
        .limit(10)
    ).all()
    next_sends = []
    for ss, r in next_rows:
        company = session.get(Company, r.company_id) if r.company_id else None
        next_sends.append(
            {
                "scheduled_send_id": ss.id,
                "recipient_id": r.id,
                "company_name": company.name if company else None,
                "send_at": ss.send_at,
                "wa_account_id": ss.wa_account_id,
                "status": ss.status,
                "attempts": ss.attempts,
                "last_error": ss.last_error,
                "overdue": ensure_utc(ss.send_at) < now,
            }
        )
    planned: dict[str, int] = {}
    for (send_at,) in session.execute(
        select(CampaignRecipient.send_at).where(
            CampaignRecipient.campaign_id == c.id,
            CampaignRecipient.send_at.is_not(None),
            CampaignRecipient.status.not_in(("excluded", "skipped", "pending")),
        )
    ).all():
        key = _local_hour(send_at, policy)
        planned[key] = planned.get(key, 0) + 1
    sent: dict[str, int] = {}
    recent = []
    messages = list(
        session.scalars(
            select(Message).where(Message.campaign_id == c.id).order_by(Message.occurred_at.desc())
        )
    )
    for m in messages:
        key = _local_hour(m.occurred_at, policy)
        if m.status != "failed":
            sent[key] = sent.get(key, 0) + 1
    for m in messages[:20]:
        r = session.scalars(
            select(CampaignRecipient).where(CampaignRecipient.message_id == m.id).limit(1)
        ).first()
        company = session.get(Company, r.company_id) if r and r.company_id else None
        recent.append(
            {
                "at": m.occurred_at,
                "message_id": m.id,
                "conversation_id": m.conversation_id,
                "company_name": company.name if company else None,
                "status": m.status,
                "recipient_status": r.status if r else None,
                "error": m.error,
            }
        )
    hours = sorted(set(planned) | set(sent))
    accounts = []
    for a in campaign_accounts(session, c):
        accounts.append(
            {
                "id": a.id,
                "label": a.label,
                "status": a.status,
                "sends_today": sends_today(session, a.id, now),
                "cap_today": account_cap_today(policy, a),
                "consecutive_failures": failures.get(a.id),
            }
        )
    stats = c.stats_json or {}
    return {
        "campaign": {"id": c.id, "name": c.name, "status": c.status},
        "status": c.status,
        "pause_reason": stats.get("pause_reason"),
        "pause_reason_ar": stats.get("pause_reason_ar"),
        "kill_switch": policy.kill_switch,
        "counts": effects.recipient_counts(session, c.id),
        "remaining": effects.remaining_sends(session, c.id),
        "next_sends": next_sends,
        "timeline": [{"hour": h, "planned": planned.get(h, 0), "sent": sent.get(h, 0)} for h in hours],
        "recent": recent,
        "accounts": accounts,
        "plan": stats.get("plan") if isinstance(stats.get("plan"), dict) else None,
    }


def _funnel(rows: list[tuple[CampaignRecipient, Message | None]]) -> dict[str, Any]:
    f = {"recipients": 0, "sent": 0, "delivered": 0, "read": 0, "replied": 0, "opted_out": 0, "failed": 0}
    for r, m in rows:
        if r.status == "excluded":
            continue
        f["recipients"] += 1
        if r.status == "failed":
            f["failed"] += 1
        if m is not None and m.status != "failed":
            f["sent"] += 1
            if m.status in ("delivered", "read", "played"):
                f["delivered"] += 1
            if m.status in ("read", "played"):
                f["read"] += 1
        if r.status in ("replied", "opted_out") and r.message_id:
            f["replied"] += 1
        if r.status == "opted_out":
            f["opted_out"] += 1
    f["reply_rate"] = round(f["replied"] / f["sent"], 4) if f["sent"] else None
    f["read_rate"] = round(f["read"] / f["sent"], 4) if f["sent"] else None
    return f


def results(session: Session, campaign_id: str) -> dict[str, Any]:
    c = get_campaign(session, campaign_id)
    rows = session.execute(
        select(CampaignRecipient, Message)
        .outerjoin(Message, Message.id == CampaignRecipient.message_id)
        .where(CampaignRecipient.campaign_id == c.id)
    ).all()
    pairs = [(r, m) for r, m in rows]
    by_variant: dict[str | None, list[tuple[CampaignRecipient, Message | None]]] = {}
    for r, m in pairs:
        by_variant.setdefault(r.variant_id, []).append((r, m))
    variants = []
    for variant_id, items in by_variant.items():
        v = session.get(TemplateVariant, variant_id) if variant_id else None
        variants.append({"variant_id": variant_id, "label": v.label if v else "الأساسي", **_funnel(items)})
    variants.sort(key=lambda x: x["label"])
    excluded: dict[str, int] = {}
    for r, _ in pairs:
        if r.status == "excluded":
            why = (r.preflight_json or {}).get("excluded_reason") or "manual"
            excluded[why] = excluded.get(why, 0) + 1
    return {
        "campaign": {"id": c.id, "name": c.name, "status": c.status},
        "funnel": _funnel(pairs),
        "by_variant": variants,
        "excluded": excluded,
        "counts": effects.recipient_counts(session, c.id),
    }


def rerun_excluded(session: Session, ctx: Ctx, campaign_id: str) -> Campaign:
    c = get_campaign(session, campaign_id)
    company_ids = list(
        dict.fromkeys(
            session.scalars(
                select(CampaignRecipient.company_id)
                .where(
                    CampaignRecipient.campaign_id == c.id,
                    CampaignRecipient.status.in_(("excluded", "failed")),
                    CampaignRecipient.company_id.is_not(None),
                )
                .order_by(CampaignRecipient.id)
            )
        )
    )
    if not company_ids:
        raise conflict("nothing_to_rerun", "لا يوجد مستلمون مستبعدون أو فاشلون")
    new = create_campaign(
        session,
        ctx,
        {
            "name": f"{c.name} — إعادة",
            "template_id": c.template_id,
            "personalization_mode": c.personalization_mode,
            "approval_mode": c.approval_mode,
            "business_hours_json": c.business_hours_json,
            "wa_account_ids": c.wa_account_ids_json or [],
            "daily_cap": c.daily_cap,
            "min_gap_seconds": c.min_gap_seconds,
            "jitter_pct": c.jitter_pct,
            "no_links_first": c.no_links_first,
            "dedupe_days": c.dedupe_days,
        },
    )
    policy = load_policy(session, new)
    result = audience.build_recipients(session, new, company_ids, policy.dedupe_days)
    new.audience_filter_json = {"company_ids": company_ids, "rerun_of": c.id}
    effects.bump_stats(new, audience=result, rerun_of=c.id)
    return new
