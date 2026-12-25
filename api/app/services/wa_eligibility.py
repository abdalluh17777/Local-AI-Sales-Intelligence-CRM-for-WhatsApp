"""Which phone channels can carry WhatsApp: ONE rule for verification, audiences, preflight, Today, filters.

A number's TYPE (mobile / 920 / landline, from ``classify_phone``) is a fact about the number. Whether it is
ON WhatsApp is a separate fact that only a check can tell: Saudi companies register WhatsApp Business on 920
and landline numbers too. So:

* every phone number can be checked on WhatsApp;
* a mobile is usable unless a check said it is not on WhatsApp (presumed reachable, unchanged policy);
* a 920 / landline number is usable only after a check said it IS on WhatsApp (most are not).
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import and_, or_

from app.models.contacts import ContactChannel
from app.models.enums import PHONE_CHANNEL_KINDS

CHECKABLE_KINDS = frozenset(k.value for k in PHONE_CHANNEL_KINDS)
CONFIRM_FIRST_KINDS = CHECKABLE_KINDS - {"mobile"}


def _kind(kind: Any) -> str:
    return str(getattr(kind, "value", kind) or "")


def is_checkable(kind: Any) -> bool:
    return _kind(kind) in CHECKABLE_KINDS


def wa_usable(kind: Any, wa_exists: bool | None) -> bool:
    k = _kind(kind)
    if k == "mobile":
        return wa_exists is not False
    if k in CONFIRM_FIRST_KINDS:
        return wa_exists is True
    return False


def wa_usable_clause() -> Any:
    """``wa_usable`` as a SQL condition on ``ContactChannel``."""

    return or_(
        and_(ContactChannel.kind == "mobile", ContactChannel.wa_exists.is_not(False)),
        and_(ContactChannel.kind.in_(sorted(CONFIRM_FIRST_KINDS)), ContactChannel.wa_exists.is_(True)),
    )


def wa_verified_clause() -> Any:
    """A phone channel a check confirmed on WhatsApp (any type)."""

    return and_(ContactChannel.kind.in_(sorted(CHECKABLE_KINDS)), ContactChannel.wa_exists.is_(True))
