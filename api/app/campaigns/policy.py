"""Effective sending policy (SPEC 11): settings + per-campaign overrides, warm-up caps, daily counters."""

from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.time import DEFAULT_BUSINESS_HOURS, ensure_utc, now_utc
from app.models.campaigns import Campaign
from app.models.whatsapp import Conversation, Message, WaAccount
from app.schemas.settings import BusinessHours, SendingPolicy
from app.services.settings import get_setting

OUTBOUND = ("outbound", "out")
INBOUND = ("inbound", "in")


@dataclass
class Policy:
    warmup: list[tuple[int, int]] = field(default_factory=lambda: [(7, 15), (7, 30)])
    steady_cap: int = 50
    min_gap_seconds: int = 90
    jitter_pct: int = 40
    typing_min_s: int = 3
    typing_max_s: int = 8
    no_links_first: bool = True
    dedupe_days: int = 14
    followup_after_read_days: int = 3
    followup_after_send_days: int = 5
    consecutive_failures_pause: int = 3
    kill_switch: bool = False
    business_hours: dict[str, Any] = field(default_factory=lambda: dict(DEFAULT_BUSINESS_HOURS))
    campaign_daily_cap: int | None = None

    @property
    def tz(self) -> ZoneInfo:
        return ZoneInfo(self.business_hours.get("timezone") or "Asia/Riyadh")


def _sending_policy(session: Session) -> SendingPolicy:
    raw = get_setting(session, "sending_policy")
    try:
        return SendingPolicy.model_validate({**SendingPolicy().model_dump(), **(raw or {})})
    except Exception:  # noqa: BLE001 - a broken stored value falls back to the defaults
        return SendingPolicy()


def _business_hours(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict) or not value:
        return None
    try:
        return BusinessHours.model_validate({**BusinessHours().model_dump(), **value}).model_dump()
    except Exception:  # noqa: BLE001
        return None


def load_policy(session: Session, campaign: Campaign | None = None) -> Policy:
    sp = _sending_policy(session)
    hours = _business_hours(get_setting(session, "business_hours")) or dict(DEFAULT_BUSINESS_HOURS)
    policy = Policy(
        warmup=[(step.days, step.cap) for step in sp.warmup],
        steady_cap=sp.steady_cap,
        min_gap_seconds=sp.min_gap_seconds,
        jitter_pct=sp.jitter_pct,
        typing_min_s=sp.typing_min_s,
        typing_max_s=sp.typing_max_s,
        no_links_first=sp.no_links_first,
        dedupe_days=sp.dedupe_days,
        followup_after_read_days=sp.followup_after_read_days,
        followup_after_send_days=sp.followup_after_send_days,
        consecutive_failures_pause=sp.consecutive_failures_pause,
        kill_switch=sp.kill_switch,
        business_hours=hours,
    )
    if campaign is not None:
        override = _business_hours(campaign.business_hours_json)
        if override:
            policy.business_hours = override
        if campaign.min_gap_seconds is not None:
            policy.min_gap_seconds = campaign.min_gap_seconds
        if campaign.jitter_pct is not None:
            policy.jitter_pct = campaign.jitter_pct
        if campaign.dedupe_days is not None:
            policy.dedupe_days = campaign.dedupe_days
        policy.no_links_first = bool(campaign.no_links_first)
        policy.campaign_daily_cap = campaign.daily_cap
    return policy


# --------------------------------------------------------------------------------------------------------
# Caps
# --------------------------------------------------------------------------------------------------------
def warmup_cap(policy: Policy, started_on: date | None, day: date) -> int:
    """Cap of new conversations on ``day`` for an account whose warm-up started on ``started_on``."""

    if started_on is None:
        return policy.steady_cap
    elapsed = (day - started_on).days
    if elapsed < 0:
        elapsed = 0
    boundary = 0
    for days, cap in policy.warmup:
        boundary += days
        if elapsed < boundary:
            return cap
    return policy.steady_cap


def account_cap(policy: Policy, account: WaAccount, day: date) -> int:
    """``wa_accounts.daily_cap`` overrides the warm-up/steady cap when set."""

    if account.daily_cap is not None:
        return int(account.daily_cap)
    return warmup_cap(policy, account.warmup_started_on, day)


def local_day(policy: Policy, when: datetime | None = None) -> date:
    return ensure_utc(when or now_utc()).astimezone(policy.tz).date()


def account_cap_today(policy: Policy, account: WaAccount) -> int:
    return account_cap(policy, account, local_day(policy))


def day_bounds(day: date, tz: ZoneInfo) -> tuple[datetime, datetime]:
    start = datetime.combine(day, time(0, 0), tzinfo=tz).astimezone(UTC)
    return start, start + timedelta(days=1)


def _new_send_filter() -> Any:
    return or_(Message.campaign_id.is_not(None), Message.sequence_step_id.is_not(None))


def sends_on_day(session: Session, account_id: str, day: date, tz: ZoneInfo) -> int:
    """New-conversation sends (campaign and sequence messages, not manual replies) on a local day."""

    start, end = day_bounds(day, tz)
    return int(
        session.scalar(
            select(func.count(Message.id))
            .join(Conversation, Conversation.id == Message.conversation_id)
            .where(
                Conversation.wa_account_id == account_id,
                Message.direction.in_(OUTBOUND),
                _new_send_filter(),
                Message.status != "failed",
                Message.occurred_at >= start,
                Message.occurred_at < end,
            )
        )
        or 0
    )


def sends_today(session: Session, account_id: str, now: datetime | None = None) -> int:
    policy_tz = ZoneInfo("Asia/Riyadh")
    hours = _business_hours(get_setting(session, "business_hours"))
    if hours:
        policy_tz = ZoneInfo(hours["timezone"])
    day = ensure_utc(now or now_utc()).astimezone(policy_tz).date()
    return sends_on_day(session, account_id, day, policy_tz)


def campaign_sends_on_day(session: Session, campaign_id: str, day: date, tz: ZoneInfo) -> int:
    start, end = day_bounds(day, tz)
    return int(
        session.scalar(
            select(func.count(Message.id)).where(
                Message.campaign_id == campaign_id,
                Message.direction.in_(OUTBOUND),
                Message.status != "failed",
                Message.occurred_at >= start,
                Message.occurred_at < end,
            )
        )
        or 0
    )


def last_send_at(session: Session, account_id: str) -> datetime | None:
    """Time of the last outbound message on the account, of any kind (campaign, sequence, manual reply,
    typed on the phone): the min-gap reference (manual sends count toward the humanised gap,
    not toward the daily new-conversation cap)."""

    return session.scalar(
        select(func.max(Message.occurred_at))
        .join(Conversation, Conversation.id == Message.conversation_id)
        .where(Conversation.wa_account_id == account_id, Message.direction.in_(OUTBOUND))
    )


def typing_ms(policy: Policy, rng: random.Random | None = None) -> int:
    rng = rng or random.Random()
    low, high = sorted((policy.typing_min_s, policy.typing_max_s))
    if high <= 0:
        return 0
    return int(rng.uniform(low, high) * 1000)
