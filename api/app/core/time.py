"""Time helpers: everything is stored in UTC and displayed in Asia/Riyadh."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any
from zoneinfo import ZoneInfo

RIYADH = ZoneInfo("Asia/Riyadh")

DEFAULT_BUSINESS_HOURS: dict[str, Any] = {
    "days": [0, 1, 2, 3, 4],  # 0 = Sunday ... 6 = Saturday
    "start": "09:30",
    "end": "16:30",
    "timezone": "Asia/Riyadh",
}


def now_utc() -> datetime:
    return datetime.now(UTC)


def ensure_utc(dt: datetime) -> datetime:
    """Return an aware UTC datetime; naive values are assumed to already be UTC."""

    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def to_riyadh(dt: datetime) -> datetime:
    return ensure_utc(dt).astimezone(RIYADH)


def riyadh_today() -> date:
    return now_utc().astimezone(RIYADH).date()


def parse_hhmm(value: str) -> dtime:
    """Parse ``HH:MM`` (24 h) into a time; raises ValueError when malformed."""

    parts = str(value).strip().split(":")
    if len(parts) != 2 or not all(p.isdigit() for p in parts):
        raise ValueError(f"invalid time {value!r}, expected HH:MM")
    hour, minute = int(parts[0]), int(parts[1])
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError(f"invalid time {value!r}, expected HH:MM")
    return dtime(hour, minute)


def sunday_based_weekday(d: date | datetime) -> int:
    """Weekday with 0 = Sunday ... 6 = Saturday (the convention used by the settings)."""

    return (d.weekday() + 1) % 7


def _bh(settings: dict[str, Any] | None) -> tuple[set[int], dtime, dtime, ZoneInfo]:
    bh = {**DEFAULT_BUSINESS_HOURS, **(settings or {})}
    return set(bh["days"]), parse_hhmm(bh["start"]), parse_hhmm(bh["end"]), ZoneInfo(bh["timezone"])


def is_business_day(d: date, settings: dict[str, Any] | None = None) -> bool:
    days, _, _, _ = _bh(settings)
    return sunday_based_weekday(d) in days


def is_within_business_hours(dt: datetime, settings: dict[str, Any] | None = None) -> bool:
    """True when ``dt`` falls on a business day inside ``[start, end)`` in the configured timezone."""

    days, start, end, tz = _bh(settings)
    local = ensure_utc(dt).astimezone(tz)
    if sunday_based_weekday(local) not in days:
        return False
    return start <= local.time().replace(tzinfo=None) < end


def business_window(d: date, settings: dict[str, Any] | None = None) -> tuple[datetime, datetime] | None:
    """UTC ``(start, end)`` of the business window on local date ``d``, or None on a day off."""

    days, start, end, tz = _bh(settings)
    if sunday_based_weekday(d) not in days:
        return None
    s = datetime.combine(d, start, tzinfo=tz).astimezone(UTC)
    e = datetime.combine(d, end, tzinfo=tz).astimezone(UTC)
    return s, e


def next_business_moment(dt: datetime, settings: dict[str, Any] | None = None) -> datetime:
    """Return ``dt`` if it is inside business hours, else the start of the next business window (UTC)."""

    if is_within_business_hours(dt, settings):
        return ensure_utc(dt)
    _, _, _, tz = _bh(settings)
    local_day = ensure_utc(dt).astimezone(tz).date()
    for offset in range(0, 15):
        window = business_window(local_day + timedelta(days=offset), settings)
        if window and window[1] > ensure_utc(dt):
            return max(window[0], ensure_utc(dt))
    raise ValueError("no business day configured")


def business_seconds_between(a: datetime, b: datetime, settings: dict[str, Any] | None = None) -> int:
    """Number of business-hour seconds in ``[a, b)``."""

    a, b = ensure_utc(a), ensure_utc(b)
    if b <= a:
        return 0
    _, _, _, tz = _bh(settings)
    total = 0
    day = a.astimezone(tz).date()
    last = b.astimezone(tz).date()
    while day <= last:
        window = business_window(day, settings)
        if window:
            s, e = max(window[0], a), min(window[1], b)
            if e > s:
                total += int((e - s).total_seconds())
        day += timedelta(days=1)
    return total
