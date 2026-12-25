"""E-mail: SMTP sending with ``aiosmtplib``, the activity log of a sent e-mail, ``mailto:`` links.

Sending happens outside any database transaction (an SMTP server can take seconds); the recipient and the
attachments are read first in a read-only session, the activity is written after the server accepted the
message. A sent e-mail moves a ``lead`` company to ``contacted`` like a logged call.
"""

from __future__ import annotations

import logging
import mimetypes
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from typing import Any
from urllib.parse import quote

import aiosmtplib
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.normalize import is_valid_email, normalize_email
from app.core.time import now_utc
from app.email.config import read_smtp
from app.models.ai import AiSuggestion
from app.models.companies import Company
from app.models.contacts import Contact, ContactChannel
from app.models.identity import User
from app.models.timeline import Attachment
from app.services import activities, attachments, audit

log = logging.getLogger("app.email")

TIMEOUT_SECONDS = 30.0
MAX_ATTACHMENTS_BYTES = 20 * 1024 * 1024


def not_configured() -> AppError:
    return AppError("email_not_configured", "البريد غير مُعدّ: أضف إعدادات SMTP من الإعدادات (المشرف)", 503)


def require_smtp() -> dict[str, Any]:
    smtp = read_smtp()
    if smtp is None:
        raise not_configured()
    return smtp


def contact_email(session: Session, contact: Contact) -> str | None:
    rows = list(
        session.scalars(
            select(ContactChannel)
            .where(ContactChannel.contact_id == contact.id, ContactChannel.kind == "email")
            .order_by(ContactChannel.is_primary.desc(), ContactChannel.created_at)
        )
    )
    for ch in rows:
        value = normalize_email(ch.value_normalized or ch.value_raw)
        if is_valid_email(value):
            return value
    return None


def resolve(session: Session, data: dict[str, Any]) -> dict[str, Any]:
    """Recipient, company/contact and attachment files for ``POST /api/email/send`` (read-only)."""

    contact = None
    company = None
    if data.get("contact_id"):
        contact = session.get(Contact, data["contact_id"])
        if contact is None:
            raise AppError("not_found", "جهة الاتصال غير موجودة", 404, {"contact_id": data["contact_id"]})
    to = normalize_email(data.get("to_email") or "") if data.get("to_email") else None
    if to is None and contact is not None:
        to = contact_email(session, contact)
        if to is None:
            raise AppError("no_email", "لا يوجد بريد إلكتروني لجهة الاتصال", 422, {"contact_id": contact.id})
    if not to or not is_valid_email(to):
        raise AppError("invalid_email", "البريد الإلكتروني غير صالح", 422, {"to": data.get("to_email")})
    company_id = data.get("company_id") or (contact.company_id if contact else None)
    if company_id:
        company = session.get(Company, company_id)
        if company is None:
            raise AppError("invalid_company", "الشركة غير موجودة", 422, {"company_id": company_id})
    if data.get("suggestion_id"):
        s = session.get(AiSuggestion, data["suggestion_id"])
        if s is not None and s.kind == "email" and s.decision == "pending":
            # the shared offer policy: a flagged draft goes out only after the operator edited it
            from app.ai.suggestions import check_offer

            check_offer(s, data.get("body_text"))
    files = []
    total = 0
    for att_id in data.get("attachment_ids") or []:
        att = session.get(Attachment, att_id)
        if att is None:
            raise AppError("not_found", "المرفق غير موجود", 404, {"attachment_id": att_id})
        path = attachments.resolve_path(att)
        if not path.is_file():
            raise AppError("file_missing", "الملف غير موجود على القرص", 404, {"attachment_id": att_id})
        content = path.read_bytes()
        total += len(content)
        if total > MAX_ATTACHMENTS_BYTES:
            raise AppError("too_large", "حجم المرفقات أكبر من 20 ميجابايت", 413)
        files.append(
            {
                "id": att.id,
                "file_name": att.file_name,
                "mime": att.mime or mimetypes.guess_type(att.file_name)[0] or "application/octet-stream",
                "content": content,
            }
        )
    return {
        "to": to,
        "contact_id": contact.id if contact else None,
        "contact_name": contact.full_name if contact else None,
        "company_id": company.id if company else None,
        "files": files,
    }


def header_value(value: Any) -> str:
    """One header line: CR, LF and other control characters become spaces. The stdlib already
    refuses a header with a line break; this keeps a stray newline in a contact name from failing the send."""

    text = "".join(" " if (ch in "\r\n\t\v\f" or ord(ch) < 32 or ord(ch) == 127) else ch for ch in str(value))
    return " ".join(text.split())


def build_message(
    smtp: dict[str, Any],
    to: str,
    subject: str,
    body_text: str,
    files: list[dict[str, Any]] | None = None,
    to_name: str | None = None,
) -> EmailMessage:
    try:
        msg = EmailMessage()
        sender = header_value(smtp["from_email"])
        from_name = header_value(smtp.get("from_name") or "")
        msg["From"] = formataddr((from_name, sender)) if from_name else sender
        to = header_value(to)
        name = header_value(to_name or "")
        msg["To"] = formataddr((name, to)) if name else to
        msg["Subject"] = header_value(subject)
        msg["Date"] = formatdate(localtime=False, usegmt=True)
        msg["Message-ID"] = make_msgid(domain=sender.split("@", 1)[-1] or None)
        msg.set_content(body_text, charset="utf-8")
        for f in files or []:
            main, _, sub = header_value(f["mime"]).replace(" ", "").partition("/")
            msg.add_attachment(
                f["content"],
                maintype=main or "application",
                subtype=sub or "octet-stream",
                filename=header_value(f["file_name"]) or "attachment",
            )
    except (ValueError, TypeError) as exc:  # a header the e-mail library refuses: the input, not a crash
        raise AppError(
            "invalid_header", "قيمة غير صالحة في ترويسة البريد", 422, {"error": str(exc)[:200]}
        ) from exc
    return msg


async def deliver(smtp: dict[str, Any], message: EmailMessage) -> None:
    port = int(smtp.get("port") or 587)
    kwargs: dict[str, Any] = {"hostname": smtp["host"], "port": port, "timeout": TIMEOUT_SECONDS}
    if smtp.get("username"):
        kwargs["username"] = smtp["username"]
        kwargs["password"] = smtp.get("password") or ""
    if smtp.get("use_tls", True):
        if port == 465:
            kwargs["use_tls"] = True
        else:
            kwargs["start_tls"] = True
    else:
        kwargs["start_tls"] = False
    try:
        await aiosmtplib.send(message, **kwargs)
    except aiosmtplib.SMTPException as exc:
        log.warning("smtp send to %s failed: %s", message.get("To"), exc)
        raise AppError(
            "email_failed", "تعذّر إرسال البريد عبر خادم SMTP", 502, {"error": str(exc)[:300]}
        ) from exc
    except OSError as exc:
        raise AppError("email_failed", "تعذّر الاتصال بخادم البريد", 502, {"error": str(exc)[:300]}) from exc


def record_sent(
    session: Session,
    ctx: Ctx,
    target: dict[str, Any],
    subject: str,
    body_text: str,
    message_id: str | None,
    suggestion_id: str | None,
) -> dict[str, Any]:
    """The ``email`` activity (when a company or contact is known), lead -> contacted, audit, suggestion."""

    activity_id = None
    files = [{"id": f["id"], "file_name": f["file_name"]} for f in target["files"]]
    if target["company_id"] or target["contact_id"]:
        row = activities.log(
            session,
            kind="email",
            actor_user_id=ctx.user_id,
            company_id=target["company_id"],
            contact_id=target["contact_id"],
            summary=subject[:500],
            payload={
                "direction": "outbound",
                "via": "smtp",
                "to": target["to"],
                "subject": subject,
                "body_text": body_text[:8000],
                "attachments": files,
                "message_id": message_id,
                "suggestion_id": suggestion_id,
            },
        )
        activity_id = row.id
        company = session.get(Company, target["company_id"]) if target["company_id"] else None
        if company is not None:
            activities.touch_company_contact(session, ctx, company, "email", row.occurred_at)
    if suggestion_id:
        s = session.get(AiSuggestion, suggestion_id)
        if s is not None and s.kind == "email" and s.decision == "pending":
            suggested = (s.payload_json or {}).get("body_text") or ""
            s.decision = "accepted" if body_text.strip() == suggested.strip() else "edited"
            s.final_text = body_text
            s.decided_by = ctx.user_id
            s.decided_at = now_utc()
    audit.record_ctx(
        session,
        ctx,
        "email.send",
        "activity" if activity_id else None,
        activity_id,
        None,
        {"to": target["to"], "subject": subject[:300], "attachments": files, "message_id": message_id},
    )
    return {"activity_id": activity_id}


def actor_email(session: Session, ctx: Ctx) -> str | None:
    user = session.get(User, ctx.user_id) if ctx.user_id else None
    return user.email if user else None


def mailto(to: str, subject: str | None, body: str | None) -> str:
    params = []
    if subject:
        params.append("subject=" + quote(subject, safe=""))
    if body:
        params.append("body=" + quote(body.replace("\r\n", "\n").replace("\n", "\r\n"), safe=""))
    return f"mailto:{quote(to, safe='@')}" + ("?" + "&".join(params) if params else "")
