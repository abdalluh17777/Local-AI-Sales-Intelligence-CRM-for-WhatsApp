"""campaign planner (capacity, spread + jitter, business hours, min gap, warm-up caps, accounts)."""

from __future__ import annotations

import random
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.campaigns.policy import Policy, warmup_cap
from app.campaigns.scheduler import (
    AccountInfo,
    WindowTooSmall,
    capacity,
    distribute,
    plan,
    respread,
    sendable_days,
    timeline,
)
from app.core.time import is_within_business_hours

RIYADH = ZoneInfo("Asia/Riyadh")
BH = {"days": [0, 1, 2, 3, 4], "start": "09:30", "end": "16:30", "timezone": "Asia/Riyadh"}
SUNDAY = datetime(2026, 10, 4, 9, 30, tzinfo=RIYADH).astimezone(UTC)  # a Sunday, 09:30 Riyadh


def account(id_: str = "A", cap: int = 50, **kw) -> AccountInfo:  # noqa: ANN003
    return AccountInfo(id_, lambda d: cap, **kw)


def gaps(times: list[datetime]) -> list[float]:
    times = sorted(times)
    return [(b - a).total_seconds() for a, b in zip(times, times[1:], strict=False)]


def test_sendable_days_intersect_window_and_business_hours() -> None:
    days = sendable_days(SUNDAY - timedelta(hours=2), SUNDAY + timedelta(days=6), BH)
    assert [d.day.isoformat() for d in days] == [
        "2026-10-04",
        "2026-10-05",
        "2026-10-06",
        "2026-10-07",
        "2026-10-08",
    ]
    assert days[0].start == SUNDAY and days[0].seconds == 7 * 3600  # Friday/Saturday skipped


def test_spread_is_even_jittered_inside_hours_and_deterministic() -> None:
    slots = plan(40, [account(cap=15)], SUNDAY, SUNDAY + timedelta(days=5), BH, 90, 40, seed=7)
    assert len(slots) == 40
    assert all(is_within_business_hours(t, BH) for _, t in slots)
    per_day = [d["count"] for d in timeline(slots)["days"]]
    assert per_day == [8, 8, 8, 8, 8]
    assert slots == plan(40, [account(cap=15)], SUNDAY, SUNDAY + timedelta(days=5), BH, 90, 40, seed=7)
    other = plan(40, [account(cap=15)], SUNDAY, SUNDAY + timedelta(days=5), BH, 90, 40, seed=8)
    assert other != slots
    # jitter: not a perfectly regular grid
    assert len({round(g) for g in gaps([t for _, t in slots[:8]])}) > 3


def test_min_gap_is_enforced_per_account_even_when_tight() -> None:
    start = SUNDAY
    slots = plan(30, [account()], start, start + timedelta(minutes=50), BH, 90, 100, seed=1)
    assert len(slots) == 30 and min(gaps([t for _, t in slots])) >= 90
    assert slots[-1][1] < start + timedelta(minutes=50)


def test_capacity_refusal_suggests_the_smallest_sufficient_window() -> None:
    with pytest.raises(WindowTooSmall) as exc:
        plan(40, [account(cap=15)], SUNDAY, SUNDAY + timedelta(hours=7), BH, 90, 40, seed=1)
    assert exc.value.needed == 40 and exc.value.capacity == 15
    suggested = exc.value.suggested_end
    assert suggested is not None
    assert capacity(SUNDAY, suggested, BH, [account(cap=15)], 90) >= 40
    assert capacity(SUNDAY, suggested - timedelta(minutes=2), BH, [account(cap=15)], 90) < 40
    assert suggested.astimezone(RIYADH).date() == date(2026, 10, 6)  # 15 + 15 + 10 on the third day


def test_gap_bound_capacity_in_a_tiny_window() -> None:
    hours = {**BH, "days": list(range(7)), "start": "00:00", "end": "23:59"}
    with pytest.raises(WindowTooSmall) as exc:
        plan(3, [account()], SUNDAY, SUNDAY + timedelta(seconds=3), hours, 2, 0, seed=1)
    assert exc.value.capacity == 2
    assert exc.value.suggested_end == SUNDAY + timedelta(seconds=5)
    assert len(plan(3, [account()], SUNDAY, SUNDAY + timedelta(seconds=10), hours, 2, 0, seed=1)) == 3


def test_warmup_caps_by_week_and_steady() -> None:
    policy = Policy()
    start = date(2026, 10, 4)
    assert [warmup_cap(policy, start, start + timedelta(days=d)) for d in (0, 6, 7, 13, 14, 60)] == [
        15,
        15,
        30,
        30,
        50,
        50,
    ]
    assert warmup_cap(policy, None, start) == 50
    caps = {start: 15, start + timedelta(days=1): 15}
    acc = AccountInfo("A", lambda d: caps.get(d, 30))
    slots = plan(45, [acc], SUNDAY, SUNDAY + timedelta(days=3), BH, 90, 40, seed=3)
    assert [d["count"] for d in timeline(slots)["days"]] == [15, 15, 15]


def test_reserved_slots_and_used_caps_are_respected() -> None:
    reserved = [SUNDAY + timedelta(minutes=m) for m in range(0, 420, 10)]  # 42 slots taken
    acc = AccountInfo("A", lambda d: 50, used={SUNDAY.astimezone(RIYADH).date(): 42}, reserved=reserved)
    slots = plan(8, [acc], SUNDAY, SUNDAY + timedelta(hours=7), BH, 90, 40, seed=2)
    for _, t in slots:
        assert all(abs((t - r).total_seconds()) >= 90 for r in reserved)
    with pytest.raises(WindowTooSmall):
        plan(9, [acc], SUNDAY, SUNDAY + timedelta(hours=7), BH, 90, 40, seed=2)


def test_multi_account_round_robin_weighted_by_cap() -> None:
    slots = plan(60, [account("A", 15), account("B", 50)], SUNDAY, SUNDAY + timedelta(hours=7), BH, 90, 40, 5)
    counts = {a["id"]: a["count"] for a in timeline(slots)["accounts"]}
    assert counts == {"A": 14, "B": 46}
    for acc in ("A", "B"):
        assert min(gaps([t for a, t in slots if a == acc])) >= 90
    order = [a for a, _ in slots[:12]]
    assert "A" in order and "B" in order  # interleaved, not one account after the other


def test_campaign_daily_cap_limits_each_day() -> None:
    slots = plan(20, [account(cap=50)], SUNDAY, SUNDAY + timedelta(days=5), BH, 90, 40, 4, campaign_cap=4)
    assert all(d["count"] <= 4 for d in timeline(slots)["days"])


def test_distribute_and_respread() -> None:
    assert distribute(10, [1, 1, 1], [2, 100, 100]) == [2, 4, 4]
    assert sum(distribute(7, [0, 0], [5, 5])) == 7
    friday_night = datetime(2026, 10, 9, 22, 0, tzinfo=RIYADH).astimezone(UTC)
    times = respread(3, friday_night, BH, 90, 40, random.Random(1))
    assert all(is_within_business_hours(t, BH) for t in times)
    assert times[0].astimezone(RIYADH).date() == date(2026, 10, 11)  # next Sunday
    assert min(gaps(times)) >= 90
