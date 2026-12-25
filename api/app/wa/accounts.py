"""WhatsApp accounts: CRM rows (``wa_accounts``) mirrored in the gateway under the same id."""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.campaigns.policy import account_cap_today, load_policy, sends_today
from app.core.deps import Ctx
from app.core.errors import AppError, conflict, not_found
from app.core.normalize import normalize_phone
from app.core.time import ensure_utc, now_utc, riyadh_today
from app.core.ws import hub
from app.models.whatsapp import Conversation, WaAccount
from app.services import audit
from app.services.notifications import notify
from app.wa.db import run_read, run_write
from app.wa.gateway import GatewayError, GatewayUnavailable, get_client
from app.wa.state import connecting

log = logging.getLogger("app.wa.accounts")

ACCOUNT_STATES = ("disconnected", "qr", "connecting", "connected", "logged_out")
CONNECTING_ALERT_SECONDS = 1800  # one notification when an account keeps reconnecting for 30 minutes
ACCOUNT_FIELDS = ("label", "daily_cap", "warmup_started_on", "is_default")
REASONS_AR = {
    "connection_lost": "انقطع الاتصال بالإنترنت أو بخوادم واتساب",
    "connection_closed": "أُغلق الاتصال",
    "bad_session": "جلسة تالفة",
    "unavailable_service": "خدمة واتساب غير متاحة",
    "connection_error": "خطأ في الاتصال",
    "restart_required": "إعادة تشغيل الجلسة",
    "qr_timeout": "انتهت مهلة رمز QR دون مسحه",
    "closed_before_pairing": "أُغلق الاتصال قبل الربط",
    "forbidden": "رفض واتساب الاتصال (قد يكون الرقم مقيداً)",
    "connection_replaced": "فُتحت الجلسة نفسها في مكان آخر",
    "multidevice_mismatch": "عدم توافق الأجهزة المرتبطة",
    "logged_out": "أُزيل الجهاز المرتبط من الهاتف",
    "manual_logout": "تسجيل خروج يدوي",
    "manual": "فصل يدوي",
}


def reason_ar(reason: str | None) -> str | None:
    if not reason:
        return None
    key = reason.split(":", 1)[0]
    return REASONS_AR.get(key, reason)


def account_dict(session: Session, a: WaAccount, warnings: list[str] | None = None) -> dict[str, Any]:
    policy = load_policy(session)
    return {
        "id": a.id,
        "label": a.label,
        "phone_e164": a.phone_e164,
        "status": a.status,
        "last_connected_at": a.last_connected_at,
        "daily_cap": a.daily_cap,
        "warmup_started_on": a.warmup_started_on,
        "is_default": a.is_default,
        "cap_today": account_cap_today(policy, a),
        "sends_today": sends_today(session, a.id),
        "created_at": a.created_at,
        "updated_at": a.updated_at,
        "warnings": warnings or [],
    }


def get_account(session: Session, account_id: str) -> WaAccount:
    a = session.get(WaAccount, account_id)
    if a is None:
        raise not_found("حساب واتساب", {"id": account_id})
    return a


def list_accounts(session: Session) -> list[dict[str, Any]]:
    rows = session.scalars(select(WaAccount).order_by(WaAccount.is_default.desc(), WaAccount.created_at))
    return [account_dict(session, a) for a in rows]


def _set_default(session: Session, account: WaAccount) -> None:
    session.execute(update(WaAccount).where(WaAccount.id != account.id).values(is_default=False))
    account.is_default = True


def create_row(session: Session, ctx: Ctx, data: dict[str, Any]) -> dict[str, Any]:
    first = not session.scalar(select(func.count(WaAccount.id)))
    a = WaAccount(
        label=data["label"],
        status="disconnected",
        daily_cap=data.get("daily_cap"),
        warmup_started_on=data.get("warmup_started_on") or riyadh_today(),
        is_default=False,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(a)
    session.flush()
    if first or data.get("is_default"):
        _set_default(session, a)
    audit.record_ctx(
        session, ctx, "wa_account.create", "wa_account", a.id, None, audit.snapshot(a, ACCOUNT_FIELDS)
    )
    return {"id": a.id, "label": a.label}


def update_account(session: Session, ctx: Ctx, account_id: str, data: dict[str, Any]) -> WaAccount:
    a = get_account(session, account_id)
    before = audit.snapshot(a, ACCOUNT_FIELDS)
    if data.get("label"):
        a.label = data["label"]
    if "daily_cap" in data:
        a.daily_cap = data["daily_cap"]
    if "warmup_started_on" in data:
        # clearing the date restarts the warm-up today (it never jumps straight to the steady cap)
        a.warmup_started_on = data["warmup_started_on"] or riyadh_today()
    if data.get("is_default") is True:
        _set_default(session, a)
    elif data.get("is_default") is False:
        a.is_default = False
    a.updated_by = ctx.user_id
    audit.record_change(
        session, ctx, "wa_account.update", "wa_account", a.id, before, audit.snapshot(a, ACCOUNT_FIELDS)
    )
    return a


def apply_status(
    session: Session,
    account: WaAccount,
    status: str,
    *,
    phone: str | None = None,
    reason: str | None = None,
    extra: dict[str, Any] | None = None,
) -> bool:
    """Store a new connection state; WS ``wa.connection`` always, notifications and pauses on changes."""

    from app.campaigns import effects

    if status not in ACCOUNT_STATES:
        return False
    previous = account.status
    account.status = status
    if status == "connecting":
        connecting.start(account.id, now_utc())
    else:
        connecting.stop(account.id)
    if phone:
        account.phone_e164 = normalize_phone(phone) or phone
    if status == "connected" and previous != "connected":
        account.last_connected_at = now_utc()
    payload = {
        "account_id": account.id,
        "label": account.label,
        "status": status,
        "previous": previous,
        "phone": account.phone_e164,
        "reason": reason,
        "reason_ar": reason_ar(reason),
        **(extra or {}),
    }
    hub.publish_after_commit(session, "wa.connection", payload)
    if previous == status:
        return False
    link = "/settings/whatsapp"
    if status == "connected":
        notify(session, None, "wa.connected", f"تم ربط واتساب: {account.label}", account.phone_e164, link)
    elif status == "logged_out":
        notify(
            session,
            None,
            "wa.logged_out",
            f"تم تسجيل الخروج من واتساب: {account.label}",
            reason_ar(reason),
            link,
        )
    elif status == "disconnected" and previous != "logged_out":
        title = (
            f"انتهت مهلة رمز QR: {account.label}"
            if reason == "qr_timeout"
            else f"انقطع اتصال واتساب: {account.label}"
        )
        notify(session, None, "wa.disconnected", title, reason_ar(reason), link)
    if status in ("disconnected", "logged_out"):
        effects.pause_campaigns_for_account(session, account.id, status, reason_ar(reason))
    return True


def check_stuck_connecting(session: Session, now: datetime) -> int:
    """Notify once per episode when an account has been ``connecting`` for ``CONNECTING_ALERT_SECONDS``
    (the gateway keeps retrying every 60 s by design; a human should look at the phone or the network)."""

    alerts = 0
    rows = list(session.scalars(select(WaAccount).where(WaAccount.status == "connecting")))
    connecting.forget_except({a.id for a in rows})
    for a in rows:
        since = connecting.start(a.id, now)  # unknown start (e.g. after an API restart): counts from now
        if connecting.alerted(a.id) or (ensure_utc(now) - since).total_seconds() < CONNECTING_ALERT_SECONDS:
            continue
        connecting.mark_alerted(a.id)
        minutes = int((ensure_utc(now) - since).total_seconds() // 60)
        notify(
            session,
            None,
            "wa.connecting_stuck",
            f"واتساب يحاول الاتصال منذ {minutes} دقيقة: {a.label}",
            "البوابة تعيد المحاولة كل دقيقة تلقائياً. تحقق من الإنترنت ومن أن الجوال متصل، "
            "أو افصل الحساب وأعد ربطه. الحملات على هذا الحساب لا تُرسل حتى يتصل.",
            "/settings/whatsapp",
        )
        log.warning("account %s has been connecting for %d minutes", a.id, minutes)
        alerts += 1
    return alerts


def _apply(session: Session, account_id: str, status: str | None, phone: str | None = None) -> None:
    a = session.get(WaAccount, account_id)
    if a is not None and status:
        apply_status(session, a, status, phone=phone)


def _basic(session: Session, account_id: str) -> dict[str, Any]:
    a = get_account(session, account_id)
    return {"id": a.id, "label": a.label, "status": a.status}


def _out(session: Session, account_id: str, warnings: list[str] | None = None) -> dict[str, Any]:
    return account_dict(session, get_account(session, account_id), warnings)


# --------------------------------------------------------------------------------------------------------
# Gateway-backed operations (async, no write lock held during gateway calls)
# --------------------------------------------------------------------------------------------------------
async def create_account(data: dict[str, Any], ctx: Ctx) -> dict[str, Any]:
    row = await run_write(create_row, ctx, data)
    warnings: list[str] = []
    try:
        await get_client().create_account(row["label"], row["id"])
    except GatewayError as exc:
        if exc.code != "wa_account_exists":
            warnings.append(exc.code)  # created in the gateway on the first connect
    return await run_read(_out, row["id"], warnings)


async def _ensure_in_gateway(account: dict[str, Any]) -> None:
    try:
        await get_client().create_account(account["label"], account["id"])
    except GatewayError as exc:
        if exc.code != "wa_account_exists":
            raise


async def connect(account_id: str, method: str | None, phone: str | None) -> dict[str, Any]:
    account = await run_read(_basic, account_id)
    if method == "pairing" and phone:
        phone = normalize_phone(phone) or phone
    client = get_client()
    try:
        result = await client.connect(account_id, method, phone)
    except GatewayError as exc:
        if exc.code not in ("wa_account_not_found", "gateway_not_found"):
            raise
        await _ensure_in_gateway(account)
        result = await client.connect(account_id, method, phone)
    status = (result or {}).get("status")
    await run_write(_apply, account_id, status)
    return {"status": status or account["status"], "pairing_code": (result or {}).get("pairing_code")}


async def qr(account_id: str) -> dict[str, Any]:
    await run_read(_basic, account_id)
    return await get_client().qr(account_id) or {}


async def pair(account_id: str, phone: str) -> dict[str, Any]:
    account = await run_read(_basic, account_id)
    phone = normalize_phone(phone) or phone
    client = get_client()
    try:
        result = await client.pair(account_id, phone)
    except GatewayError as exc:
        if exc.code not in ("wa_account_not_found", "gateway_not_found"):
            raise
        await _ensure_in_gateway(account)
        result = await client.pair(account_id, phone)
    return {"code": (result or {}).get("code")}


async def logout(account_id: str, ctx: Ctx) -> dict[str, Any]:
    await run_read(_basic, account_id)
    result = await get_client().logout(account_id)
    await run_write(_audit_action, ctx, account_id, "wa_account.logout")
    await run_write(_apply, account_id, (result or {}).get("status") or "disconnected")
    return await run_read(_out, account_id)


async def disconnect(account_id: str, ctx: Ctx) -> dict[str, Any]:
    await run_read(_basic, account_id)
    result = await get_client().disconnect(account_id)
    await run_write(_audit_action, ctx, account_id, "wa_account.disconnect")
    await run_write(_apply, account_id, (result or {}).get("status") or "disconnected")
    return await run_read(_out, account_id)


def _audit_action(session: Session, ctx: Ctx, account_id: str, action: str) -> None:
    audit.record_ctx(session, ctx, action, "wa_account", account_id, None, None)


async def status(account_id: str) -> dict[str, Any]:
    account = await run_read(_basic, account_id)
    live: dict[str, Any] | None = None
    reachable = True
    try:
        live = await get_client().status(account_id, timeout=5.0)
    except GatewayUnavailable:
        reachable = False
    except GatewayError as exc:
        live = {"error": exc.code}
    live_status = (live or {}).get("status")
    if live_status in ACCOUNT_STATES and live_status != account["status"]:
        await run_write(_apply, account_id, live_status, (live or {}).get("phone"))
    return {"account": await run_read(_out, account_id), "reachable": reachable, "live": live}


def _check_deletable(session: Session, account_id: str) -> dict[str, Any]:
    a = get_account(session, account_id)
    if a.status not in ("disconnected", "logged_out"):
        raise conflict("wa_account_busy", "افصل الحساب أو سجّل الخروج قبل حذفه", {"status": a.status})
    conversations = (
        session.scalar(select(func.count(Conversation.id)).where(Conversation.wa_account_id == a.id)) or 0
    )
    if conversations:
        raise conflict("has_conversations", "لا يمكن حذف حساب له محادثات", {"conversations": conversations})
    return {"id": a.id}


def _delete_row(session: Session, ctx: Ctx, account_id: str) -> None:
    a = get_account(session, account_id)
    was_default = a.is_default
    audit.record_ctx(
        session, ctx, "wa_account.delete", "wa_account", a.id, audit.snapshot(a, ACCOUNT_FIELDS), None
    )
    session.delete(a)
    session.flush()
    if was_default:
        nxt = session.scalars(select(WaAccount).order_by(WaAccount.created_at).limit(1)).first()
        if nxt is not None:
            nxt.is_default = True


async def delete(account_id: str, ctx: Ctx) -> None:
    await run_read(_check_deletable, account_id)
    try:
        await get_client().delete_account(account_id)
    except GatewayError as exc:
        if exc.code not in ("wa_account_not_found", "gateway_not_found"):
            if exc.code == "wa_account_busy":
                raise AppError("wa_account_busy", "الحساب ما زال نشطاً في البوابة؛ افصله أولاً", 409) from exc
            raise
    await run_write(_delete_row, ctx, account_id)
