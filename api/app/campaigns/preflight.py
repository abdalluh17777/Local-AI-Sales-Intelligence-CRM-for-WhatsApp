"""Pre-flight checks per recipient: a traffic light with reasons (SPEC section 6).

green  = verified mobile, not blocklisted, no message in ``dedupe_days``, every variable filled, proofread
         passed, no link when ``no_links_first``.
yellow = unverified number, proofread suggestions, missing AI hook, an AI hook dropped by the grounding checks
         (``ai_hook_dropped`` with the flags), long text.
red    = blocklisted / opted out, missing channel, a channel that is not a phone or a 920 / landline number no
         check confirmed on WhatsApp (``not_mobile``), not on WhatsApp, duplicate company, recent
         contact, missing variables, empty text, link in a first message. Red cannot be approved.

``preflight_json``: ``{"color", "reasons": [{"code", "level", "message_ar"}], "checked_at", "proofread",
"missing_variables", ...}``; other keys (``planned_account_id``, ``replied_at``) are preserved.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.campaigns.policy import Policy
from app.campaigns.render import FIRST_MESSAGE_MAX_CHARS, MAX_LENGTH_WARN, contains_link
from app.core.time import now_utc
from app.db.session import read_session
from app.models.campaigns import Campaign, CampaignRecipient
from app.models.contacts import Contact, ContactChannel
from app.models.whatsapp import Conversation, Message
from app.services.wa_eligibility import wa_usable
from app.wa import hooks
from app.wa.service import channel_jid, is_blocked

RED, YELLOW, GREEN = "red", "yellow", "green"

REASONS: dict[str, tuple[str, str]] = {
    "no_channel": (RED, "لا يوجد رقم صالح لواتساب"),
    "no_mobile": (RED, "لا يوجد رقم صالح لواتساب"),
    "not_mobile": (RED, "رقم 920 أو ثابت لم يُتحقق من وجوده على واتساب"),
    "wa_not_exists": (RED, "الرقم غير مسجل في واتساب"),
    "blocklisted": (RED, "الرقم في قائمة المنع"),
    "opted_out": (RED, "جهة الاتصال ألغت الاشتراك"),
    "duplicate_company": (RED, "الشركة مكررة في الحملة"),
    "recent_contact": (RED, "تم التواصل خلال فترة منع التكرار"),
    "missing_variables": (RED, "متغيرات غير معبأة"),
    "render_error": (RED, "تعذر توليد النص"),
    "empty_text": (RED, "النص فارغ"),
    "link_not_allowed": (RED, "الرسالة الأولى تحتوي رابطاً"),
    "held": (RED, "موقوف مؤقتاً: طلب إلغاء محتمل بانتظار قرار المشغل"),
    "unverified": (YELLOW, "الرقم لم يُتحقق منه في واتساب"),
    "proofread_changes": (YELLOW, "التدقيق اقترح تعديلات"),
    "ai_hook_missing": (YELLOW, "لم تُكتب جملة التخصيص"),
    "ai_hook_dropped": (YELLOW, "حُذفت جملة التخصيص لأن المدقق الآلي لم يجد لها مصدراً موثوقاً"),
    "too_long": (YELLOW, "الرسالة أطول من الحد المسموح للرسالة الأولى (450 حرفًا)"),
}

# ``hold``: a suspected opt-out paused this recipient (app.campaigns.effects); it survives re-renders and
# keeps the recipient red until the operator confirms the opt-out or releases the hold
KEEP_KEYS = ("planned_account_id", "replied_at", "excluded_reason", "render", "hold")


def hold_reasons(recipient: CampaignRecipient) -> list[dict[str, Any]]:
    return [reason("held")] if (recipient.preflight_json or {}).get("hold") else []


def reason(code: str, **detail: Any) -> dict[str, Any]:
    level, message = REASONS.get(code, (RED, code))
    item: dict[str, Any] = {"code": code, "level": level, "message_ar": message}
    if detail:
        item["detail"] = detail
    return item


def color_of(reasons: list[dict[str, Any]]) -> str:
    levels = {r.get("level") for r in reasons}
    if RED in levels:
        return RED
    if YELLOW in levels:
        return YELLOW
    return GREEN


def recent_contact(
    session: Session,
    *,
    company_id: str | None,
    jid: str | None,
    days: int,
    exclude_campaign_id: str | None = None,
    now: Any = None,
) -> bool:
    """Any message (either direction) with the company or the number within ``days``."""

    if days <= 0 or (not company_id and not jid):
        return False
    since = (now or now_utc()) - timedelta(days=days)
    conds = []
    if company_id:
        conds.append(Conversation.company_id == company_id)
    if jid:
        conds.append(Conversation.wa_jid == jid)
    stmt = (
        select(func.count(Message.id))
        .join(Conversation, Conversation.id == Message.conversation_id)
        .where(or_(*conds), Message.occurred_at >= since, Message.status != "failed")
    )
    if exclude_campaign_id:
        stmt = stmt.where(or_(Message.campaign_id.is_(None), Message.campaign_id != exclude_campaign_id))
    return bool(session.scalar(stmt))


def channel_reasons(
    session: Session,
    channel: ContactChannel | None,
    contact: Contact | None,
) -> list[dict[str, Any]]:
    reasons: list[dict[str, Any]] = []
    if channel is None:
        return [reason("no_channel")]
    if channel.wa_exists is False:
        reasons.append(reason("wa_not_exists"))
    elif not wa_usable(channel.kind, channel.wa_exists):
        reasons.append(reason("not_mobile"))  # not a phone, or a 920 / landline number nobody checked yet
    elif channel.wa_exists is None:
        reasons.append(reason("unverified"))
    if is_blocked(session, channel.value_e164, channel_jid(channel)):
        reasons.append(reason("blocklisted"))
    if contact is not None and contact.consent_status == "opted_out":
        reasons.append(reason("opted_out"))
    return reasons


def recipient_reasons(
    session: Session,
    campaign: Campaign,
    recipient: CampaignRecipient,
    policy: Policy,
    *,
    check_text: bool = True,
    now: Any = None,
) -> list[dict[str, Any]]:
    """Every synchronous check (the dispatcher re-runs this right before sending)."""

    channel = (
        session.get(ContactChannel, recipient.contact_channel_id) if recipient.contact_channel_id else None
    )
    contact = session.get(Contact, recipient.contact_id) if recipient.contact_id else None
    reasons = channel_reasons(session, channel, contact)
    if recipient.company_id:
        earlier = session.scalar(
            select(func.count(CampaignRecipient.id)).where(
                CampaignRecipient.campaign_id == campaign.id,
                CampaignRecipient.company_id == recipient.company_id,
                CampaignRecipient.id < recipient.id,
                CampaignRecipient.status != "excluded",
            )
        )
        if earlier:
            reasons.append(reason("duplicate_company"))
    if recent_contact(
        session,
        company_id=recipient.company_id,
        jid=channel_jid(channel),
        days=policy.dedupe_days,
        exclude_campaign_id=campaign.id,
        now=now,
    ):
        reasons.append(reason("recent_contact", days=policy.dedupe_days))
    if check_text:
        reasons += text_reasons(recipient.rendered_text, policy)
    return reasons


def text_reasons(text: str | None, policy: Policy, *, first_message: bool = True) -> list[dict[str, Any]]:
    if not text or not text.strip():
        return [reason("empty_text")]
    reasons = []
    if first_message and policy.no_links_first and contains_link(text):
        reasons.append(reason("link_not_allowed"))
    limit = FIRST_MESSAGE_MAX_CHARS if first_message else MAX_LENGTH_WARN
    if len(text) > limit:
        reasons.append(reason("too_long", length=len(text), limit=limit))
    return reasons


def ai_required(campaign: Campaign, template: Any | None) -> bool:
    return campaign.personalization_mode in ("variables+ai_hook", "ai_full_draft") or bool(
        getattr(template, "requires_ai_hook", False)
    )


async def proofread_unlocked(text: str | None, protected: list[str] | None = None) -> dict[str, Any] | None:
    """Run the proofreader with a read-only session, so a slow model never holds the database write lock.

    ``protected``: data values in ``text`` (``render.protected_values``) that must come back byte-for-byte;
    a proofreader that changes one is retried, then the original text is kept with no suggested changes."""

    if not text or not hooks.has_proofreader():
        return None
    with read_session() as session:
        return await hooks.proofread(session, text, [p for p in protected or [] if p in text])


async def proofread_written_part(
    text: str | None, ai_hook: str | None, protected: list[str]
) -> dict[str, Any] | None:
    """Proofreading of a rendered campaign message: only the sentence written for this recipient (AI hook).

    The template text was approved once (and is proofread in the template editor), and the data values are
    copied as they are; asking the model about them again for every recipient produced unstable suggestions on
    approved wording and names (a live test, October 2026) and cost one model call per recipient. The result
    describes the hook; ``corrected_text`` is the whole message with the corrected hook in place."""

    hook = (ai_hook or "").strip()
    if not text or not hook or hook not in text:
        return None
    result = await proofread_unlocked(hook, protected)
    if not result:
        return None
    corrected = result.get("corrected_text") or hook
    return {**result, "scope": "ai_hook", "part": hook, "corrected_text": text.replace(hook, corrected, 1)}


def build_preflight(
    session: Session,
    campaign: Campaign,
    recipient: CampaignRecipient,
    policy: Policy,
    *,
    template: Any | None = None,
    missing_variables: list[str] | None = None,
    render_errors: list[dict[str, Any]] | None = None,
    proofread_result: dict[str, Any] | None = None,
    hook_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """The traffic light from the synchronous checks plus an already computed proofreading result.

    ``hook_meta`` is the AI hook outcome of this render (``{job_id, flags, dropped, drop_flags}``); None = the
    one stored with the previous render (``preflight_json.render.ai_hook``, e.g. after an inline edit)."""

    reasons = recipient_reasons(session, campaign, recipient, policy, check_text=not missing_variables)
    reasons += hold_reasons(recipient)
    if missing_variables:
        reasons.append(reason("missing_variables", names=missing_variables))
    if render_errors:
        reasons.append(reason("render_error", errors=render_errors))
    if hook_meta is None:
        hook_meta = ((recipient.preflight_json or {}).get("render") or {}).get("ai_hook") or {}
    if ai_required(campaign, template) and not (recipient.ai_hook or "").strip():
        if hook_meta.get("dropped"):
            # the model wrote a sentence that cites nothing (or a number from nowhere): sent without it
            reasons.append(
                reason(
                    "ai_hook_dropped",
                    flags=hook_meta.get("drop_flags") or hook_meta.get("flags") or [],
                    job_id=hook_meta.get("job_id"),
                )
            )
        else:
            reasons.append(reason("ai_hook_missing"))
    if proofread_result and proofread_result.get("changes"):
        changes = proofread_result["changes"]
        # the suggestions themselves travel with the reason, so the review grid can show what to change
        shown = [
            {"from": str(c.get("from", "")), "to": str(c.get("to", "")), "reason": str(c.get("reason", ""))}
            for c in changes[:5]
            if isinstance(c, dict)
        ]
        reasons.append(reason("proofread_changes", count=len(changes), changes=shown))
    previous = recipient.preflight_json or {}
    result = {k: previous[k] for k in KEEP_KEYS if k in previous}
    result.update(
        {
            "color": color_of(reasons),
            "reasons": reasons,
            "checked_at": now_utc().isoformat(),
            "missing_variables": missing_variables or [],
            "proofread": proofread_result,
        }
    )
    return result


def sync_preflight(
    session: Session, campaign: Campaign, recipient: CampaignRecipient, policy: Policy
) -> dict[str, Any]:
    """Pre-flight without proofreading (after an inline edit when no proofreader is wanted)."""

    reasons = recipient_reasons(session, campaign, recipient, policy) + hold_reasons(recipient)
    previous = recipient.preflight_json or {}
    result = {k: previous[k] for k in KEEP_KEYS if k in previous}
    result.update(
        {
            "color": color_of(reasons),
            "reasons": reasons,
            "checked_at": now_utc().isoformat(),
            "missing_variables": [],
        }
    )
    return result
