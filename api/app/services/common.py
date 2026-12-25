"""Service helpers: pagination, sorting, lookups."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, TypeVar

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.core.errors import AppError, not_found

M = TypeVar("M")


def get_or_404(session: Session, model: type[M], obj_id: str, entity_ar: str = "العنصر") -> M:
    obj = session.get(model, obj_id)
    if obj is None:
        raise not_found(entity_ar, {"id": obj_id})
    return obj


def apply_sort(stmt: Select[Any], sort: str | None, allowed: dict[str, Any], default: str) -> Select[Any]:
    """``sort`` is ``field`` or ``-field``; unknown fields are a 422 ``invalid_sort``."""

    spec = sort or default
    orders = []
    for part in [p.strip() for p in spec.split(",") if p.strip()]:
        desc = part.startswith("-")
        name = part[1:] if desc else part
        column = allowed.get(name)
        if column is None:
            raise AppError(
                "invalid_sort", "حقل الترتيب غير مدعوم", 422, {"field": name, "allowed": sorted(allowed)}
            )
        orders.append(column.desc() if desc else column.asc())
    id_col = allowed.get("id")
    if id_col is not None:
        orders.append(id_col.asc())
    return stmt.order_by(*orders)


def paginate(session: Session, stmt: Select[Any], page: int, page_size: int) -> tuple[list[Any], int]:
    total = session.scalar(select(func.count()).select_from(stmt.order_by(None).subquery())) or 0
    rows = list(session.scalars(stmt.limit(page_size).offset((page - 1) * page_size)))
    return rows, int(total)


def clean_str(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


def page_list(
    items: list[M],
    page: int,
    page_size: int,
    sort: str | None,
    keys: dict[str, Callable[[M], Any]],
    default: str,
) -> tuple[list[M], int]:
    """Sort and slice a small in-memory list with the same ``sort`` syntax as ``apply_sort``."""

    spec = sort or default
    ordered = list(items)
    for part in reversed([p.strip() for p in spec.split(",") if p.strip()]):
        desc = part.startswith("-")
        name = part[1:] if desc else part
        key = keys.get(name)
        if key is None:
            raise AppError(
                "invalid_sort", "حقل الترتيب غير مدعوم", 422, {"field": name, "allowed": sorted(keys)}
            )
        ordered.sort(key=lambda item, k=key: (k(item) is None, k(item)), reverse=desc)
    start = (page - 1) * page_size
    return ordered[start : start + page_size], len(ordered)
