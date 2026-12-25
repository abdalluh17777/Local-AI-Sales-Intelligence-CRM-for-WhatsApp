"""Message templates and their A/B variants (SPEC sections 4 and 10, Templates)."""

from __future__ import annotations

from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.campaigns.render import (
    build_context,
    contains_link,
    extract_placeholders,
    extract_variables,
    render_text,
    validate_template,
)
from app.core.deps import Ctx
from app.core.errors import AppError, conflict, not_found
from app.core.normalize import like_escape
from app.models.campaigns import Campaign, CampaignRecipient, SequenceStep, Template, TemplateVariant
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.whatsapp import Message
from app.services import audit
from app.services.settings import get_setting

TEMPLATE_FIELDS = (
    "name",
    "channel",
    "purpose",
    "audience_class",
    "body",
    "variables_json",
    "requires_ai_hook",
    "is_active",
)


def _check_body(body: str) -> None:
    errors = validate_template(body)
    if errors:
        raise AppError("invalid_template", "القالب غير صالح", 422, errors)


def variants_of(session: Session, template_id: str) -> list[TemplateVariant]:
    return list(
        session.scalars(
            select(TemplateVariant)
            .where(TemplateVariant.template_id == template_id)
            .order_by(TemplateVariant.label, TemplateVariant.created_at)
        )
    )


def variant_stats(session: Session, template_id: str) -> dict[str | None, dict[str, Any]]:
    """Per-variant ``sent`` / ``replied`` from campaign recipients (``None`` = the base body)."""

    sent_states = ("sent", "delivered", "read", "replied", "opted_out")
    rows = session.execute(
        select(CampaignRecipient.variant_id, CampaignRecipient.status, func.count(CampaignRecipient.id))
        .join(Campaign, Campaign.id == CampaignRecipient.campaign_id)
        .where(
            Campaign.template_id == template_id,
            CampaignRecipient.message_id.is_not(None),
            CampaignRecipient.status.in_(sent_states),
        )
        .group_by(CampaignRecipient.variant_id, CampaignRecipient.status)
    ).all()
    out: dict[str | None, dict[str, Any]] = {}
    for variant_id, status, n in rows:
        item = out.setdefault(variant_id, {"sent": 0, "replied": 0})
        item["sent"] += int(n)
        if status in ("replied", "opted_out"):
            item["replied"] += int(n)
    for item in out.values():
        item["reply_rate"] = round(item["replied"] / item["sent"], 4) if item["sent"] else None
    return out


def template_dict(session: Session, t: Template, with_variants: bool = True) -> dict[str, Any]:
    stats = variant_stats(session, t.id) if with_variants else {}
    variants = []
    if with_variants:
        for v in variants_of(session, t.id):
            variants.append(
                {
                    "id": v.id,
                    "template_id": v.template_id,
                    "label": v.label,
                    "body": v.body,
                    "weight": v.weight,
                    "placeholders": extract_placeholders(v.body),
                    "has_link": contains_link(v.body),
                    "stats": stats.get(v.id, {"sent": 0, "replied": 0, "reply_rate": None}),
                    "created_at": v.created_at,
                    "updated_at": v.updated_at,
                }
            )
    return {
        "id": t.id,
        "name": t.name,
        "channel": t.channel,
        "purpose": t.purpose,
        "audience_class": t.audience_class,
        "body": t.body,
        "variables_json": t.variables_json,
        "requires_ai_hook": t.requires_ai_hook,
        "is_active": t.is_active,
        "sent_count": t.sent_count or 0,
        "replied_count": t.replied_count or 0,
        "reply_rate": t.reply_rate,
        "performance": {
            "sent": t.sent_count or 0,
            "replied": t.replied_count or 0,
            "reply_rate": t.reply_rate,
            "base": stats.get(None, {"sent": 0, "replied": 0, "reply_rate": None}),
        },
        "placeholders": extract_placeholders(t.body),
        "variables": extract_variables(t.body),
        "has_link": contains_link(t.body),
        "variants": variants,
        "created_at": t.created_at,
        "updated_at": t.updated_at,
    }


def get_template(session: Session, template_id: str) -> Template:
    t = session.get(Template, template_id)
    if t is None:
        raise not_found("القالب", {"id": template_id})
    return t


def list_templates(
    session: Session,
    *,
    purpose: list[str] | None,
    is_active: bool | None,
    q: str | None,
    page: int,
    page_size: int,
    audience_class: list[str] | None = None,
) -> tuple[list[Template], int]:
    stmt = select(Template)
    if purpose:
        stmt = stmt.where(Template.purpose.in_(purpose))
    if audience_class:
        named = [c for c in audience_class if c not in ("none", "null", "")]
        conds = [Template.audience_class.in_(named)] if named else []
        if len(named) != len(audience_class):
            conds.append(Template.audience_class.is_(None))  # «none» = templates for every class
        stmt = stmt.where(or_(*conds))
    if is_active is not None:
        stmt = stmt.where(Template.is_active.is_(is_active))
    if q:
        pattern = f"%{like_escape(q.strip())}%"
        stmt = stmt.where(
            or_(Template.name.like(pattern, escape="\\"), Template.body.like(pattern, escape="\\"))
        )
    total = int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = list(
        session.scalars(
            stmt.order_by(Template.updated_at.desc(), Template.id)
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
    )
    return rows, total


def create_template(session: Session, ctx: Ctx, data: dict[str, Any]) -> Template:
    _check_body(data["body"])
    for v in data.get("variants") or []:
        _check_body(v["body"])
    t = Template(
        name=data["name"],
        channel=data.get("channel") or "whatsapp",
        purpose=str(data.get("purpose") or "opening"),
        audience_class=data.get("audience_class"),
        body=data["body"],
        variables_json=data.get("variables_json") or extract_variables(data["body"]),
        requires_ai_hook=bool(data.get("requires_ai_hook")),
        is_active=data.get("is_active", True),
        sent_count=0,
        replied_count=0,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(t)
    session.flush()
    for v in data.get("variants") or []:
        add_variant(session, ctx, t, v, audit_it=False)
    audit.record_ctx(
        session, ctx, "template.create", "template", t.id, None, audit.snapshot(t, TEMPLATE_FIELDS)
    )
    return t


def update_template(session: Session, ctx: Ctx, template_id: str, data: dict[str, Any]) -> Template:
    t = get_template(session, template_id)
    before = audit.snapshot(t, TEMPLATE_FIELDS)
    if data.get("body") is not None:
        _check_body(data["body"])
        t.body = data["body"]
        if "variables_json" not in data:
            t.variables_json = extract_variables(t.body)
    for key in ("name", "channel", "purpose", "requires_ai_hook", "is_active", "variables_json"):
        if key in data and data[key] is not None:
            setattr(t, key, str(data[key]) if key == "purpose" else data[key])
    if "audience_class" in data:
        t.audience_class = data["audience_class"]
    t.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "template.update", "template", t.id, before, audit.snapshot(t, TEMPLATE_FIELDS)
    )
    return t


ARCHIVED_SUFFIX = " (مؤرشف)"


def archive_template(session: Session, ctx: Ctx, t: Template) -> Template:
    """Keep a used template for its history: inactive, its name suffixed «(مؤرشف)»."""

    before = audit.snapshot(t, TEMPLATE_FIELDS)
    t.is_active = False
    if not t.name.endswith(ARCHIVED_SUFFIX.strip()):
        t.name = (t.name[: 200 - len(ARCHIVED_SUFFIX)] + ARCHIVED_SUFFIX).strip()
    t.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "template.archive", "template", t.id, before, audit.snapshot(t, TEMPLATE_FIELDS)
    )
    return t


def delete_template(session: Session, ctx: Ctx, template_id: str, archive: bool = False) -> Template | None:
    """Delete an unused template; a used one gets 409 ``template_in_use``, or with ``archive`` is archived
    (returned) instead."""

    t = get_template(session, template_id)
    campaigns = session.scalar(select(func.count(Campaign.id)).where(Campaign.template_id == t.id)) or 0
    steps = session.scalar(select(func.count(SequenceStep.id)).where(SequenceStep.template_id == t.id)) or 0
    # messages sent with it are "use" too: deleting it would orphan their performance statistics
    messages = session.scalar(select(func.count(Message.id)).where(Message.template_id == t.id)) or 0
    if (campaigns or steps or messages) and archive:
        return archive_template(session, ctx, t)
    if campaigns or steps or messages:
        raise conflict(
            "template_in_use",
            "القالب مستخدم في حملة أو تسلسل أو أُرسلت به رسائل؛ عطّله بدلاً من حذفه",
            {"campaigns": campaigns, "sequence_steps": steps, "messages": messages},
        )
    audit.record_ctx(
        session, ctx, "template.delete", "template", t.id, audit.snapshot(t, TEMPLATE_FIELDS), None
    )
    session.delete(t)
    return None


def add_variant(
    session: Session, ctx: Ctx, t: Template, data: dict[str, Any], audit_it: bool = True
) -> TemplateVariant:
    _check_body(data["body"])
    label = (data.get("label") or "").strip()
    if not label:
        used = {v.label for v in variants_of(session, t.id)}
        label = next(ch for ch in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" if ch not in used)
    v = TemplateVariant(
        template_id=t.id,
        label=label[:10],
        body=data["body"],
        weight=int(data.get("weight", 1)),
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(v)
    session.flush()
    if audit_it:
        audit.record_ctx(
            session,
            ctx,
            "template.variant_create",
            "template",
            t.id,
            None,
            {"variant_id": v.id, "label": v.label},
        )
    return v


def get_variant(session: Session, template_id: str, variant_id: str) -> TemplateVariant:
    v = session.get(TemplateVariant, variant_id)
    if v is None or v.template_id != template_id:
        raise not_found("النسخة", {"id": variant_id})
    return v


def update_variant(
    session: Session, ctx: Ctx, template_id: str, variant_id: str, data: dict[str, Any]
) -> TemplateVariant:
    v = get_variant(session, template_id, variant_id)
    before = {"label": v.label, "body": v.body, "weight": v.weight}
    if data.get("body") is not None:
        _check_body(data["body"])
        v.body = data["body"]
    if data.get("label"):
        v.label = data["label"][:10]
    if data.get("weight") is not None:
        v.weight = int(data["weight"])
    v.updated_by = ctx.user_id
    audit.record_change(
        session,
        ctx,
        "template.variant_update",
        "template",
        template_id,
        before,
        {"label": v.label, "body": v.body, "weight": v.weight},
    )
    return v


def delete_variant(session: Session, ctx: Ctx, template_id: str, variant_id: str) -> None:
    v = get_variant(session, template_id, variant_id)
    audit.record_ctx(
        session,
        ctx,
        "template.variant_delete",
        "template",
        template_id,
        {"variant_id": v.id, "label": v.label},
        None,
    )
    session.delete(v)


def brand(session: Session) -> dict[str, Any]:
    value = get_setting(session, "brand")
    return value if isinstance(value, dict) else {}


def preview(session: Session, template_id: str | None, data: dict[str, Any]) -> dict[str, Any]:
    """Render a template (or an unsaved ``body``) against a real company/contact."""

    body = data.get("body")
    variant_id = data.get("variant_id")
    if body is None:
        t = get_template(session, template_id) if template_id else None
        if t is None:
            raise AppError("validation", "أرسل نص القالب أو معرفه", 422)
        body = t.body
        if variant_id:
            body = get_variant(session, t.id, variant_id).body
    company = session.get(Company, data["company_id"])
    if company is None:
        raise not_found("الشركة", {"id": data["company_id"]})
    contact = None
    if data.get("contact_id"):
        contact = session.get(Contact, data["contact_id"])
        if contact is None:
            raise not_found("جهة الاتصال", {"id": data["contact_id"]})
    else:
        from app.campaigns.audience import pick_channel

        contact, _, _ = pick_channel(session, company.id)
        if contact is None:
            contact = session.scalars(
                select(Contact).where(Contact.company_id == company.id).limit(1)
            ).first()
    context = build_context(company, contact, brand(session), data.get("ai_hook") or "")
    seed = data.get("seed") if data.get("seed") is not None else f"preview:{company.id}"
    result = render_text(body, context, seed)
    out = result.as_dict()
    out["variant_id"] = variant_id
    out["contact_id"] = contact.id if contact else None
    out["errors"] = result.errors or validate_template(body)
    return out
