"""Audit log: one row per write, with only the changed fields in ``before_json`` / ``after_json``.

Usage from a service::

    before = audit.snapshot(company, FIELDS)
    ...apply changes...
    audit.record_change(session, ctx, "company.update", "company", company.id, before,
                        audit.snapshot(company, FIELDS))
"""

from __future__ import annotations

from datetime import date, datetime
from enum import Enum
from typing import TYPE_CHECKING, Any

from sqlalchemy.orm import Session

from app.core.time import now_utc
from app.models.system import AuditLog

if TYPE_CHECKING:
    from app.core.deps import Ctx

MAX_VALUE_CHARS = 2000


def jsonable(value: Any) -> Any:
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [jsonable(v) for v in value]
    if isinstance(value, str) and len(value) > MAX_VALUE_CHARS:
        return value[:MAX_VALUE_CHARS] + "…"
    return value


def snapshot(obj: Any, fields: list[str] | tuple[str, ...]) -> dict[str, Any]:
    return {f: jsonable(getattr(obj, f, None)) for f in fields}


def diff(
    before: dict[str, Any] | None, after: dict[str, Any] | None
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Keep only keys whose values differ."""

    before, after = before or {}, after or {}
    keys = [k for k in {**before, **after} if before.get(k) != after.get(k)]
    return {k: before.get(k) for k in keys if k in before}, {k: after.get(k) for k in keys if k in after}


def record(
    session: Session,
    *,
    actor_user_id: str | None,
    action: str,
    entity_type: str | None = None,
    entity_id: str | None = None,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
    ip: str | None = None,
    actor_label: str | None = None,
) -> AuditLog:
    from app.core.principal import ACTOR_LABEL

    row = AuditLog(
        actor_user_id=actor_user_id,
        actor_label=(actor_label or ACTOR_LABEL.get() or None),
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        before_json=jsonable(before) if before else None,
        after_json=jsonable(after) if after else None,
        at=now_utc(),
        ip=ip,
    )
    session.add(row)
    return row


def record_ctx(
    session: Session,
    ctx: Ctx | None,
    action: str,
    entity_type: str | None = None,
    entity_id: str | None = None,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
) -> AuditLog:
    return record(
        session,
        actor_user_id=ctx.user_id if ctx else None,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        before=before,
        after=after,
        ip=ctx.ip if ctx else None,
        actor_label=ctx.actor_label if ctx else None,
    )


def record_change(
    session: Session,
    ctx: Ctx | None,
    action: str,
    entity_type: str,
    entity_id: str,
    before: dict[str, Any],
    after: dict[str, Any],
) -> AuditLog | None:
    """Record an update with changed fields only; nothing is written when nothing changed."""

    b, a = diff(before, after)
    if not b and not a:
        return None
    return record_ctx(session, ctx, action, entity_type, entity_id, b, a)
