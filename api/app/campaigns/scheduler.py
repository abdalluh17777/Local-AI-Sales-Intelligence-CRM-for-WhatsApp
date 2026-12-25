"""Campaign planner (SPEC section 6, scheduling algorithm). Pure functions; deterministic for a given seed.

1. Sendable time = the campaign window intersected with business days/hours, one span per local day.
2. Capacity per day and account = min(daily cap left after warm-up and already-counted sends, number of
   ``min_gap``-spaced slots that fit around slots already reserved on that account); the campaign's own
   daily cap limits the day total. Too little capacity -> ``WindowTooSmall`` with the smallest sufficient
   window end.
3. Each day gets a share of the sends proportional to its sendable seconds (clamped to its capacity); inside
   a day the first send is at the span start + ``uniform(0, min_gap)`` (a
   campaign starts sending when its window opens, not in the middle of it) and the others at ``k * span / q``
   (k = 1…q-1) + ``uniform(-jitter, +jitter) * span / q``; accounts are interleaved (weighted round-robin by
   remaining cap) and every account keeps ``min_gap`` between its sends and away from its reserved slots.
"""

from __future__ import annotations

import bisect
import math
import random
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from app.core.time import business_window, ensure_utc, next_business_moment

SUGGEST_HORIZON_DAYS = 90


@dataclass
class AccountInfo:
    id: str
    cap_for_day: Callable[[date], int]
    used: dict[date, int] = field(default_factory=dict)  # sends already counted per local day
    reserved: list[datetime] = field(default_factory=list)  # slots already taken on this account

    def __post_init__(self) -> None:
        self.reserved = sorted(ensure_utc(t) for t in self.reserved)


@dataclass
class DaySpan:
    day: date
    start: datetime
    end: datetime

    @property
    def seconds(self) -> float:
        return (self.end - self.start).total_seconds()


class WindowTooSmall(Exception):
    def __init__(self, needed: int, capacity: int, suggested_end: datetime | None) -> None:
        super().__init__(f"window too small: need {needed}, capacity {capacity}")
        self.needed = needed
        self.capacity = capacity
        self.suggested_end = suggested_end


def sendable_days(
    window_start: datetime, window_end: datetime, business_hours: dict[str, Any]
) -> list[DaySpan]:
    ws, we = ensure_utc(window_start), ensure_utc(window_end)
    if we <= ws:
        return []
    tz = ZoneInfo(business_hours.get("timezone") or "Asia/Riyadh")
    day = ws.astimezone(tz).date()
    last = we.astimezone(tz).date()
    spans: list[DaySpan] = []
    while day <= last:
        window = business_window(day, business_hours)
        if window:
            s, e = max(window[0], ws), min(window[1], we)
            if e > s:
                spans.append(DaySpan(day, s, e))
        day += timedelta(days=1)
    return spans


def _gap(min_gap: float) -> timedelta:
    return timedelta(seconds=max(float(min_gap), 1.0))


def _conflict(t: datetime, obstacles: list[datetime], gap: timedelta) -> datetime | None:
    """The reserved slot closer than ``gap`` to ``t`` (the latest such), if any."""

    hi = bisect.bisect_left(obstacles, t + gap)
    lo = bisect.bisect_right(obstacles, t - gap)
    if hi > lo:
        return obstacles[hi - 1]
    return None


def pack(
    start: datetime, end: datetime, min_gap: float, obstacles: list[datetime], limit: int
) -> list[datetime]:
    """Earliest ``min_gap``-spaced slots in ``[start, end)`` that keep ``min_gap`` from ``obstacles``."""

    gap = _gap(min_gap)
    out: list[datetime] = []
    t = start
    while t < end and len(out) < limit:
        hit = _conflict(t, obstacles, gap)
        if hit is not None:
            t = hit + gap
            continue
        out.append(t)
        t += gap
    return out


def _fit(
    desired: list[datetime], start: datetime, end: datetime, min_gap: float, obstacles: list[datetime]
) -> list[datetime]:
    gap = _gap(min_gap)
    # forward pass
    placed: list[datetime] = []
    cursor = start
    ok = True
    for t in sorted(desired):
        t = max(t, cursor)
        while (hit := _conflict(t, obstacles, gap)) is not None:
            t = hit + gap
        if t >= end:
            ok = False
            break
        placed.append(t)
        cursor = t + gap
    if ok:
        return placed
    # backward pass
    placed = []
    cursor = end - timedelta(seconds=1)
    ok = True
    for t in sorted(desired, reverse=True):
        t = min(t, cursor)
        while (hit := _conflict(t, obstacles, gap)) is not None:
            t = obstacles[bisect.bisect_right(obstacles, t - gap)] - gap  # before the earliest clash
        if t < start:
            ok = False
            break
        placed.append(t)
        cursor = t - gap
    if ok:
        return sorted(placed)
    # evenly spaced subset of the tightest packing (always fits when the capacity check passed)
    grid = pack(start, end, min_gap, obstacles, limit=10**6)
    k = len(desired)
    if len(grid) < k:
        raise WindowTooSmall(k, len(grid), None)
    if k == 1:
        return [grid[len(grid) // 2]]
    return [grid[round(i * (len(grid) - 1) / (k - 1))] for i in range(k)]


def distribute(n: int, weights: list[float], caps: list[int]) -> list[int]:
    """Split ``n`` proportionally to ``weights`` (largest remainder) without exceeding ``caps``."""

    alloc = [0] * len(weights)
    remaining = n
    active = [i for i in range(len(weights)) if caps[i] > 0]
    while remaining > 0 and active:
        total = sum(max(weights[i], 0) for i in active)
        shares = {
            i: remaining * ((max(weights[i], 0) / total) if total > 0 else 1 / len(active)) for i in active
        }
        give = {i: math.floor(s) for i, s in shares.items()}
        leftover = remaining - sum(give.values())
        for i in sorted(active, key=lambda i: (-(shares[i] - give[i]), i))[:leftover]:
            give[i] += 1
        progress = 0
        for i in active:
            add = min(give[i], caps[i] - alloc[i])
            alloc[i] += add
            remaining -= add
            progress += add
        active = [i for i in active if alloc[i] < caps[i]]
        if progress == 0:
            break
    return alloc


def _day_caps(
    days: list[DaySpan], accounts: list[AccountInfo], min_gap: float, campaign_cap: int | None
) -> list[tuple[dict[str, int], int]]:
    out = []
    for d in days:
        caps: dict[str, int] = {}
        for a in accounts:
            left = max(0, int(a.cap_for_day(d.day)) - int(a.used.get(d.day, 0)))
            caps[a.id] = len(pack(d.start, d.end, min_gap, a.reserved, limit=left)) if left else 0
        total = sum(caps.values())
        if campaign_cap is not None:
            total = min(total, max(0, int(campaign_cap)))
        out.append((caps, total))
    return out


def capacity(
    window_start: datetime,
    window_end: datetime,
    business_hours: dict[str, Any],
    accounts: list[AccountInfo],
    min_gap: float,
    campaign_cap: int | None = None,
) -> int:
    days = sendable_days(window_start, window_end, business_hours)
    return sum(total for _, total in _day_caps(days, accounts, min_gap, campaign_cap))


def suggest_window_end(
    n: int,
    window_start: datetime,
    window_end: datetime,
    business_hours: dict[str, Any],
    accounts: list[AccountInfo],
    min_gap: float,
    campaign_cap: int | None = None,
) -> datetime | None:
    """Smallest window end whose capacity reaches ``n`` (within 90 days; rounded up to the minute for windows
    of an hour or more, to the second below that)."""

    lo = ensure_utc(window_end)
    hi = lo + timedelta(days=SUGGEST_HORIZON_DAYS)

    def enough(end: datetime) -> bool:
        return capacity(window_start, end, business_hours, accounts, min_gap, campaign_cap) >= n

    if not enough(hi):
        return None
    lo_s, hi_s = 0, int((hi - lo).total_seconds())
    while hi_s - lo_s > 1:
        mid = (lo_s + hi_s) // 2
        if enough(lo + timedelta(seconds=mid)):
            hi_s = mid
        else:
            lo_s = mid
    end = lo + timedelta(seconds=hi_s)
    if end - ensure_utc(window_start) < timedelta(hours=1):
        return end.replace(microsecond=0) + (timedelta(seconds=1) if end.microsecond else timedelta(0))
    rounded = end.replace(second=0, microsecond=0)
    return rounded + timedelta(minutes=1) if rounded < end else rounded


def plan(
    n: int,
    accounts: list[AccountInfo],
    window_start: datetime,
    window_end: datetime,
    business_hours: dict[str, Any],
    min_gap: float,
    jitter_pct: float,
    seed: Any,
    campaign_cap: int | None = None,
) -> list[tuple[str, datetime]]:
    """``n`` (account_id, send_at) slots sorted by time, or ``WindowTooSmall``."""

    if n <= 0:
        return []
    if not accounts:
        raise WindowTooSmall(n, 0, None)
    days = sendable_days(window_start, window_end, business_hours)
    day_caps = _day_caps(days, accounts, min_gap, campaign_cap)
    total = sum(t for _, t in day_caps)
    if total < n:
        raise WindowTooSmall(
            n,
            total,
            suggest_window_end(n, window_start, window_end, business_hours, accounts, min_gap, campaign_cap),
        )
    rng = random.Random(f"{seed}:plan")
    jitter = max(0.0, min(float(jitter_pct), 100.0)) / 100.0
    quotas = distribute(n, [d.seconds for d in days], [t for _, t in day_caps])
    slots: list[tuple[str, datetime]] = []
    by_id = {a.id: a for a in accounts}
    for d, (caps, _), q in zip(days, day_caps, quotas, strict=True):
        if q <= 0:
            continue
        span = d.seconds
        step = span / q
        last = max(span - 1.0, 0.0)
        # sending starts when the window (or the business day) opens, a small
        # jitter in [0, min_gap) after it, and the rest is spread from there across the span
        first = min(rng.uniform(0.0, max(float(min_gap), 1.0)), last)
        desired = [d.start + timedelta(seconds=first)]
        for i in range(1, q):
            offset = i * step + rng.uniform(-jitter, jitter) * step
            offset = min(max(offset, first), last)
            desired.append(d.start + timedelta(seconds=offset))
        desired.sort()
        ids = [a.id for a in accounts]
        acc_quota = dict(zip(ids, distribute(q, [caps[i] for i in ids], [caps[i] for i in ids]), strict=True))
        assigned: dict[str, list[datetime]] = {i: [] for i in ids}
        for t in desired:
            open_ids = [i for i in ids if len(assigned[i]) < acc_quota[i]]
            pick = max(
                open_ids, key=lambda i: ((acc_quota[i] - len(assigned[i])) / acc_quota[i], -ids.index(i))
            )
            assigned[pick].append(t)
        for account_id, times in assigned.items():
            if times:
                placed = _fit(times, d.start, d.end, min_gap, by_id[account_id].reserved)
                slots += [(account_id, t) for t in placed]
    slots.sort(key=lambda s: s[1])
    return slots


def respread(
    count: int,
    start: datetime,
    business_hours: dict[str, Any],
    min_gap: float,
    jitter_pct: float,
    rng: random.Random,
    obstacles: list[datetime] | None = None,
) -> list[datetime]:
    """Times for ``count`` overdue sends from ``start`` on: ``min_gap`` (+ jitter) apart, inside business
    hours."""

    obstacles = sorted(ensure_utc(t) for t in obstacles or [])
    gap = _gap(min_gap)
    jitter = max(0.0, min(float(jitter_pct), 100.0)) / 100.0
    out: list[datetime] = []
    t = next_business_moment(ensure_utc(start) + gap * rng.uniform(0.2, 1.0), business_hours)
    for _ in range(count):
        guard = 0
        while (hit := _conflict(t, obstacles, gap)) is not None and guard < 10_000:
            t = next_business_moment(hit + gap, business_hours)
            guard += 1
        out.append(t)
        t = next_business_moment(t + gap * (1 + rng.uniform(0, jitter)), business_hours)
    return out


def timeline(slots: list[tuple[str, datetime]], tz_name: str = "Asia/Riyadh") -> dict[str, Any]:
    """Buckets per local hour and day, plus per-account counts."""

    tz = ZoneInfo(tz_name)
    hours: dict[str, int] = {}
    days: dict[str, int] = {}
    per_account: dict[str, int] = {}
    for account_id, t in slots:
        local = ensure_utc(t).astimezone(tz)
        hour_key = local.replace(minute=0, second=0, microsecond=0).isoformat()
        hours[hour_key] = hours.get(hour_key, 0) + 1
        days[local.date().isoformat()] = days.get(local.date().isoformat(), 0) + 1
        per_account[account_id] = per_account.get(account_id, 0) + 1
    return {
        "hours": [{"start": k, "count": v} for k, v in sorted(hours.items())],
        "days": [{"day": k, "count": v} for k, v in sorted(days.items())],
        "accounts": [{"id": k, "count": v} for k, v in per_account.items()],
    }
