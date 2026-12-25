"""Application errors with Arabic, user-safe messages and the JSON error envelope.

Every error response has the shape ``{"error": {"code": str, "message_ar": str, "detail": Any}}``.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError, OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException

log = logging.getLogger("app.errors")


class AppError(Exception):
    """Raise anywhere in a request to return ``{"error": {...}}`` with ``status``."""

    def __init__(
        self,
        code: str,
        message_ar: str,
        status: int = 400,
        detail: Any = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(f"{code}: {message_ar}")
        self.code = code
        self.message_ar = message_ar
        self.status = status
        self.detail = detail
        self.headers = headers


def not_found(entity: str = "العنصر", detail: Any = None) -> AppError:
    return AppError("not_found", f"{entity} غير موجود", 404, detail)


def conflict(code: str, message_ar: str, detail: Any = None) -> AppError:
    return AppError(code, message_ar, 409, detail)


def forbidden(message_ar: str = "ليست لديك صلاحية لهذا الإجراء", detail: Any = None) -> AppError:
    return AppError("forbidden", message_ar, 403, detail)


def auth_required() -> AppError:
    return AppError("auth_required", "يلزم تسجيل الدخول", 401)


def bad_request(code: str, message_ar: str, detail: Any = None) -> AppError:
    return AppError(code, message_ar, 422, detail)


_STATUS_CODES: dict[int, tuple[str, str]] = {
    400: ("bad_request", "طلب غير صالح"),
    401: ("auth_required", "يلزم تسجيل الدخول"),
    403: ("forbidden", "ليست لديك صلاحية لهذا الإجراء"),
    404: ("not_found", "المورد المطلوب غير موجود"),
    405: ("method_not_allowed", "الطريقة غير مسموح بها"),
    409: ("conflict", "تعارض مع بيانات موجودة"),
    413: ("too_large", "حجم الطلب أكبر من المسموح"),
    422: ("validation", "بيانات غير صالحة"),
    429: ("too_many_attempts", "محاولات كثيرة، حاول لاحقاً"),
    500: ("internal", "حدث خطأ غير متوقع في الخادم"),
    503: ("unavailable", "الخدمة غير متاحة مؤقتاً"),
}


def error_body(code: str, message_ar: str, detail: Any = None) -> dict[str, Any]:
    return {"error": {"code": code, "message_ar": message_ar, "detail": jsonable_encoder(detail)}}


def _clean_validation_errors(errors: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for err in errors:
        item: dict[str, Any] = {
            "type": err.get("type"),
            "loc": list(err.get("loc", ())),
            "msg": err.get("msg"),
        }
        ctx = err.get("ctx")
        if ctx:
            item["ctx"] = {
                k: (v if isinstance(v, (str, int, float, bool, type(None))) else str(v))
                for k, v in ctx.items()
            }
        cleaned.append(item)
    return cleaned


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            error_body(exc.code, exc.message_ar, exc.detail), status_code=exc.status, headers=exc.headers
        )

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(
            error_body("validation", "بيانات غير صالحة", _clean_validation_errors(exc.errors())),
            status_code=422,
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code, message = _STATUS_CODES.get(exc.status_code, ("http_error", "تعذر تنفيذ الطلب"))
        detail = exc.detail if isinstance(exc.detail, (dict, list)) else None
        return JSONResponse(
            error_body(code, message, detail),
            status_code=exc.status_code,
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(IntegrityError)
    async def _integrity(_: Request, exc: IntegrityError) -> JSONResponse:
        log.warning("integrity error: %s", exc.orig)
        return JSONResponse(error_body("conflict", "تعارض مع بيانات موجودة", None), status_code=409)

    @app.exception_handler(OperationalError)
    async def _operational(_: Request, exc: OperationalError) -> JSONResponse:
        log.error("database error: %s", exc.orig)
        return JSONResponse(
            error_body("db_busy", "قاعدة البيانات مشغولة، حاول مرة أخرى", None), status_code=503
        )

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error", exc_info=exc)
        return JSONResponse(error_body("internal", "حدث خطأ غير متوقع في الخادم", None), status_code=500)
