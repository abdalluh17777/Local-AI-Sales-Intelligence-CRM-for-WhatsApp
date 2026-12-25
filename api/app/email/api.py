"""E-mail endpoints (``/api/email``): SMTP settings (admin), test, AI draft, send, ``mailto:`` fallback."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator, model_validator

from app.ai.dto import AiResultOut
from app.core.deps import DB, AdminCtx, CurrentUser
from app.core.errors import AppError
from app.core.normalize import is_valid_email, normalize_email
from app.db.session import read_session
from app.email import config, service
from app.models.contacts import Contact
from app.schemas.common import ERROR_RESPONSES
from app.services import audit
from app.wa.db import WaAdminCtx, WaCtx, run_read, run_write

router = APIRouter(prefix="/email", tags=["email"], responses=ERROR_RESPONSES)


def _strip_crlf(value: Any) -> Any:
    """Header fields are one line: CR/LF become spaces before validation."""

    if isinstance(value, str):
        return " ".join(value.replace("\r", " ").replace("\n", " ").split())
    return value


class EmailSettingsIn(BaseModel):
    host: str = Field(min_length=1, max_length=200)
    port: int = Field(default=587, ge=1, le=65535)
    username: str | None = Field(default=None, max_length=320)
    password: str | None = Field(
        default=None,
        max_length=500,
        description="null or «********» = keep the stored password; '' = remove it",
    )
    from_name: str | None = Field(default=None, max_length=200)
    from_email: str = Field(min_length=3, max_length=320)
    use_tls: bool = Field(default=True, description="port 465 = implicit TLS, other ports = STARTTLS")

    @field_validator("host", "username", "from_name", "from_email", mode="before")
    @classmethod
    def _one_line(cls, value: Any) -> Any:
        return _strip_crlf(value)


class EmailSettingsOut(BaseModel):
    configured: bool
    host: str | None = None
    port: int | None = None
    username: str | None = None
    password: str | None = Field(default=None, description="«********» when a password is stored")
    has_password: bool
    from_name: str | None = None
    from_email: str | None = None
    use_tls: bool | None = None


class EmailTestOut(BaseModel):
    sent: bool
    to: str


class EmailDraftIn(BaseModel):
    company_id: str
    contact_id: str | None = None
    purpose: Literal["opening", "followup", "quote", "custom"] = "opening"
    instructions: str | None = Field(default=None, max_length=2000)


class EmailSendIn(BaseModel):
    contact_id: str | None = None
    to_email: str | None = Field(default=None, max_length=320)
    company_id: str | None = Field(default=None, description="defaults to the contact's company")
    subject: str = Field(min_length=1, max_length=300)
    body_text: str = Field(min_length=1, max_length=20000)
    attachment_ids: list[str] = Field(default_factory=list, max_length=10)
    suggestion_id: str | None = Field(default=None, description="the `email` suggestion this text came from")

    @field_validator("subject", "to_email", mode="before")
    @classmethod
    def _one_line(cls, value: Any) -> Any:
        return _strip_crlf(value)

    @model_validator(mode="after")
    def _recipient(self) -> EmailSendIn:
        if not self.contact_id and not self.to_email:
            raise ValueError("contact_id or to_email is required")
        return self


class EmailSendOut(BaseModel):
    sent: bool
    to: str
    message_id: str | None
    activity_id: str | None


class MailtoOut(BaseModel):
    url: str
    to: str


# --------------------------------------------------------------------------------------------------------
# Settings (admin)
# --------------------------------------------------------------------------------------------------------
@router.get("/settings", response_model=EmailSettingsOut)
def get_settings_(ctx: AdminCtx) -> dict[str, Any]:
    """SMTP settings from ``data\\secrets.json`` (the password is masked)."""

    return config.masked(config.read_smtp())


@router.put("/settings", response_model=EmailSettingsOut)
def put_settings(body: EmailSettingsIn, db: DB, ctx: AdminCtx) -> dict[str, Any]:
    from_email = normalize_email(body.from_email)
    if not is_valid_email(from_email):
        raise AppError("invalid_email", "بريد المُرسل غير صالح", 422, {"from_email": body.from_email})
    current = config.read_smtp() or {}
    password = body.password
    if password is None or password == config.MASK:
        password = current.get("password")
    value = {
        "host": body.host.strip(),
        "port": body.port,
        "username": (body.username or "").strip() or None,
        "password": password or None,
        "from_name": (body.from_name or "").strip() or None,
        "from_email": from_email,
        "use_tls": body.use_tls,
    }
    config.write_smtp(value)
    audit.record_ctx(
        db,
        ctx,
        "email.settings",
        "setting",
        None,
        None,
        {k: v for k, v in value.items() if k != "password"} | {"has_password": bool(value["password"])},
    )
    db.commit()
    return config.masked(config.read_smtp())


@router.delete("/settings", status_code=204, response_class=Response)
def delete_settings(db: DB, ctx: AdminCtx) -> Response:
    config.write_smtp(None)
    audit.record_ctx(db, ctx, "email.settings_removed", "setting", None, None, None)
    db.commit()
    return Response(status_code=204)


@router.post("/test", response_model=EmailTestOut)
async def send_test(ctx: WaAdminCtx) -> dict[str, Any]:
    """Send a test e-mail to the signed-in admin's address."""

    smtp = service.require_smtp()
    to = await run_read(service.actor_email, ctx)
    if not to or not is_valid_email(to):
        raise AppError("no_email", "لا يوجد بريد صالح لحسابك", 422)
    message = service.build_message(
        smtp,
        to,
        "اختبار بريد AI Sales CRM",
        "هذه رسالة اختبار من AI Sales CRM: إعدادات البريد تعمل.\n",
    )
    await service.deliver(smtp, message)
    await run_write(lambda s: audit.record_ctx(s, ctx, "email.test", None, None, None, {"to": to}))
    return {"sent": True, "to": to}


# --------------------------------------------------------------------------------------------------------
# Draft (AI), send, mailto
# --------------------------------------------------------------------------------------------------------
@router.post("/draft", response_model=AiResultOut)
async def draft(body: EmailDraftIn, ctx: WaCtx) -> AiResultOut:
    """AI job ``email_draft`` (memory bundle + the usual guardrails) -> one ``email`` suggestion."""

    from app.ai.jobs import run_job_ex
    from app.ai.service import result_out

    with read_session() as s:
        res = await run_job_ex(s, "email_draft", body.model_dump(), actor_user_id=ctx.user_id)
    return result_out(res)


@router.post("/send", response_model=EmailSendOut)
async def send(body: EmailSendIn, ctx: WaCtx) -> dict[str, Any]:
    """Send through SMTP (503 ``email_not_configured`` without settings); logs an ``email`` activity and moves
    a ``lead`` company to ``contacted``."""

    smtp = service.require_smtp()
    target = await run_read(service.resolve, body.model_dump())
    message = service.build_message(
        smtp, target["to"], body.subject.strip(), body.body_text, target["files"], target["contact_name"]
    )
    await service.deliver(smtp, message)
    message_id = message.get("Message-ID")
    result = await run_write(
        service.record_sent, ctx, target, body.subject.strip(), body.body_text, message_id, body.suggestion_id
    )
    return {"sent": True, "to": target["to"], "message_id": message_id, "activity_id": result["activity_id"]}


@router.get("/mailto", response_model=MailtoOut)
def mailto(
    db: DB,
    user: CurrentUser,
    contact_id: str | None = None,
    to: Annotated[str | None, Query(max_length=320)] = None,
    subject: Annotated[str | None, Query(max_length=300)] = None,
    body: Annotated[str | None, Query(max_length=8000)] = None,
) -> dict[str, Any]:
    """A ``mailto:`` URL (fallback when SMTP is not configured: the operator's own mail program sends)."""

    address = normalize_email(to) if to else None
    if address is None and contact_id:
        contact = db.get(Contact, contact_id)
        if contact is None:
            raise AppError("not_found", "جهة الاتصال غير موجودة", 404, {"contact_id": contact_id})
        address = service.contact_email(db, contact)
    if not address or not is_valid_email(address):
        raise AppError("no_email", "لا يوجد بريد إلكتروني صالح", 422)
    return {"url": service.mailto(address, subject, body), "to": address}
