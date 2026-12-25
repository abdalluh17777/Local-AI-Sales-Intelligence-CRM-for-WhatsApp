"""Report computations for ``/api/reports/*`` (SPEC section 10 «Reports»).

Every figure is computed by SQL aggregates: grouped subqueries joined once, and correlated lookups that ride
the ``(conversation_id, occurred_at)`` index of ``messages``. Nothing loops over rows issuing queries, so the
cost grows with the number of groups, not with 100k companies or messages. Calendar buckets (days, weekdays,
hours, months) are Asia/Riyadh: Saudi Arabia keeps UTC+3 all year, so SQLite's ``strftime(..., '+180
minutes')`` is exact. Definitions of every number are in README.md next to this file.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from datetime import time as dtime
from typing import Any

from dateutil.relativedelta import relativedelta
from sqlalchemy import Integer, and_, case, cast, func, literal, literal_column, or_, select
from sqlalchemy.orm import Session, aliased
from sqlalchemy.sql import ColumnElement, Subquery

from app.core.errors import AppError, not_found
from app.core.time import RIYADH, now_utc, riyadh_today
from app.db.base import UTCDateTime
from app.models.ai import AiSuggestion
from app.models.campaigns import Campaign, CampaignRecipient, Template, TemplateVariant
from app.models.companies import Company
from app.models.contacts import Contact
from app.models.deals import Deal, Pipeline, PipelineStage, Quote
from app.models.identity import Shift, User
from app.models.timeline import Activity
from app.models.whatsapp import Conversation, Message
from app.reports import schemas as s
from app.services import deals as deals_service

# --------------------------------------------------------------------------------------------------------
# Vocabulary
# --------------------------------------------------------------------------------------------------------
INBOUND = ("inbound", "in")
OUTBOUND = ("outbound", "out")
READ_STATUSES = ("read", "played")
INTERESTED_INTENTS = ("interested", "wants_details", "wants_price", "wants_demo")
OPEN_CONVERSATION_STATES = ("new", "awaiting_reply", "replied", "engaged")
ACTIVE_CAMPAIGN_STATES = ("scheduled", "running", "paused")
REPLIED_RECIPIENT_STATES = ("replied", "opted_out")  # an opt-out is an answer (as in the campaign results)

STEPS = ("targeted", "sent", "delivered", "read", "replied", "interested", "demo", "quote", "won")
RANK = {step: i for i, step in enumerate(STEPS)}  # "reached at least": targeted 0 ... won 8
MIN_VARIANT_SENDS = 5
ATTEMPT_GAP_DAYS = 0.5  # an outbound message >= 12 h after the previous message is a new attempt
LOOKBACK_DAYS = 7  # history read before the period by ``timeline`` (see its docstring)
TOP_INTENTS = 5
TOP_LOST_REASONS = 10
MAX_RANGE_DAYS = 3660
DEFAULT_DAYS = 30
RANGE_DAYS = {"7d": 7, "30d": 30, "90d": 90}
FUNNEL_GROUPS = ("audit_class", "city", "campaign", "variant", "owner")
ACTIVITY_GROUPS = ("user", "shift", "day")
CLASS_ORDER = {c: i for i, c in enumerate(("A1", "A2", "B", "C", "E", "X"))}

WEEKDAYS_AR = ("الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت")
INTENT_AR = {
    "interested": "مهتم",
    "wants_details": "يريد تفاصيل",
    "wants_price": "يسأل عن السعر",
    "wants_demo": "يريد عرضًا توضيحيًا",
    "not_now": "ليس الآن",
    "not_interested": "غير مهتم",
    "wrong_person": "الشخص غير المناسب",
    "redirect_to": "أحالنا إلى شخص آخر",
    "question": "سؤال",
    "opt_out": "طلب التوقف",
    "other": "أخرى",
}
BUCKETS: tuple[tuple[str, str, float, float | None], ...] = (
    ("lt_1h", "أقل من ساعة", 0.0, 60.0),
    ("1_4h", "من 1 إلى 4 ساعات", 60.0, 240.0),
    ("4_24h", "من 4 إلى 24 ساعة", 240.0, 1440.0),
    ("1_3d", "من يوم إلى 3 أيام", 1440.0, 4320.0),
    ("gt_3d", "أكثر من 3 أيام", 4320.0, None),
)
NO_CLASS = "غير مصنف"
NO_CITY = "غير محدد"
NO_OWNER = "بلا مسؤول"
NO_CAMPAIGN = "حملة محذوفة"
BASE_TEXT = "النص الأساسي"
NO_REASON = "غير محدد"
UNKNOWN_USER = "مستخدم محذوف"
NONE_LABELS = {
    "audit_class": NO_CLASS,
    "city": NO_CITY,
    "owner": NO_OWNER,
    "campaign": NO_CAMPAIGN,
    "variant": BASE_TEXT,
}

_OFFSET = RIYADH.utcoffset(datetime(2026, 1, 1))
TZ_SHIFT = f"{int(_OFFSET.total_seconds() // 60) if _OFFSET else 0:+d} minutes"  # "+180 minutes"


# --------------------------------------------------------------------------------------------------------
# Period and filters
# --------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Period:
    date_from: date
    date_to: date

    @property
    def start(self) -> datetime:
        return datetime.combine(self.date_from, dtime.min, tzinfo=RIYADH).astimezone(UTC)

    @property
    def end(self) -> datetime:
        """Exclusive: midnight (Riyadh) after the last day."""

        return datetime.combine(self.date_to + timedelta(days=1), dtime.min, tzinfo=RIYADH).astimezone(UTC)

    @property
    def days(self) -> int:
        return (self.date_to - self.date_from).days + 1

    def out(self) -> s.PeriodOut:
        return s.PeriodOut(from_date=self.date_from, to_date=self.date_to, days=self.days)


@dataclass(frozen=True)
class Filters:
    period: Period
    account_id: str | None = None
    campaign_id: str | None = None
    owner_user_id: str | None = None

    def out(self) -> s.FiltersOut:
        return s.FiltersOut(
            account_id=self.account_id, campaign_id=self.campaign_id, owner_user_id=self.owner_user_id
        )


def make_period(
    date_from: date | None = None,
    date_to: date | None = None,
    range_key: str | None = None,
    today: date | None = None,
) -> Period:
    """``from``/``to`` are Riyadh calendar days, both inclusive; default: the last 30 days up to today."""

    to = date_to or today or riyadh_today()
    if date_from is None:
        frm = to - timedelta(days=RANGE_DAYS.get(range_key or "", DEFAULT_DAYS) - 1)
    else:
        frm = date_from
    if frm > to:
        raise AppError(
            "invalid_range",
            "تاريخ البداية بعد تاريخ النهاية",
            422,
            {"from": frm.isoformat(), "to": to.isoformat()},
        )
    if (to - frm).days + 1 > MAX_RANGE_DAYS:
        raise AppError(
            "range_too_long", "الفترة المطلوبة أطول من عشر سنوات", 422, {"max_days": MAX_RANGE_DAYS}
        )
    return Period(frm, to)


# --------------------------------------------------------------------------------------------------------
# SQL helpers
# --------------------------------------------------------------------------------------------------------
def local_part(fmt: str, col: Any) -> ColumnElement[Any]:
    """``strftime`` of a UTC column in Riyadh time (``%w`` weekday 0 = Sunday, ``%H`` hour, ``%Y-%m-%d``)."""

    # constants rendered inline (not bound) so a GROUP BY on the same expression matches it exactly
    return func.strftime(literal_column(f"'{fmt}'"), col, literal_column(f"'{TZ_SHIFT}'"))


def minutes_between(later: Any, earlier: Any) -> ColumnElement[Any]:
    return (func.julianday(later) - func.julianday(earlier)) * 1440.0


def in_period(col: Any, period: Period) -> ColumnElement[bool]:
    return and_(col >= period.start, col < period.end)


def sent_ok(m: Any) -> ColumnElement[bool]:
    """An outbound message that left (or probably left) the phone: anything but ``failed``."""

    return and_(m.direction.in_(OUTBOUND), m.status != "failed")


def rate(n: float, d: float) -> float | None:
    return round(n / d, 4) if d else None


def pct(n: float, d: float) -> float | None:
    return round(100.0 * n / d, 1) if d else None


def money(value: Any) -> float:
    return round(float(value or 0), 2)


def as_int(value: Any) -> int:
    return int(value or 0)


def message_scope(m: Any, f: Filters, *, campaign: str | None = "message") -> list[ColumnElement[bool]]:
    """Account / owner / campaign conditions for a query over ``messages`` (aliases avoid auto-correlation).

    ``campaign="message"``: the message itself belongs to the campaign; ``"conversation"``: any message of the
    conversation does (used for inbound messages); ``None``: the campaign filter does not apply.
    """

    conds: list[ColumnElement[bool]] = []
    if f.account_id:
        c = aliased(Conversation)
        conds.append(m.conversation_id.in_(select(c.id).where(c.wa_account_id == f.account_id)))
    if f.owner_user_id:
        c, co = aliased(Conversation), aliased(Company)
        conds.append(
            m.conversation_id.in_(
                select(c.id).join(co, co.id == c.company_id).where(co.owner_user_id == f.owner_user_id)
            )
        )
    if f.campaign_id and campaign == "message":
        conds.append(m.campaign_id == f.campaign_id)
    elif f.campaign_id and campaign == "conversation":
        cm = aliased(Message)
        conds.append(m.conversation_id.in_(select(cm.conversation_id).where(cm.campaign_id == f.campaign_id)))
    return conds


def company_scope(f: Filters) -> list[ColumnElement[bool]]:
    conds: list[ColumnElement[bool]] = []
    if f.owner_user_id:
        conds.append(Company.owner_user_id == f.owner_user_id)
    if f.campaign_id:
        r = aliased(CampaignRecipient)
        conds.append(
            Company.id.in_(select(r.company_id).where(r.campaign_id == f.campaign_id, r.status != "excluded"))
        )
    return conds


def previous_direction(m: Any) -> Any:
    """Direction of the message before ``m`` in its conversation (failed sends ignored), or NULL."""

    p = aliased(Message)
    return (
        select(p.direction)
        .where(
            p.conversation_id == m.conversation_id,
            p.status != "failed",
            or_(p.occurred_at < m.occurred_at, and_(p.occurred_at == m.occurred_at, p.id < m.id)),
        )
        .order_by(p.occurred_at.desc(), p.id.desc())
        .limit(1)
        .scalar_subquery()
    )


def timeline(period: Period) -> Subquery:
    """Every non-failed message from a week before ``period`` onwards, in conversation order, with its
    neighbours (one windowed pass instead of a lookup per message):

    * ``prev_dir`` / ``prev_at``: the previous message;
    * ``attempt`` (1/0): an outbound message that opens a new attempt: the conversation's first message, the
      first after a customer message, or one sent >= 12 h after the previous message (a burst is one attempt);
    * ``next_in_at``: the customer's next message; ``next_manual_at``: the operators' next manual message;
    * ``next_attempt_at``: our next attempt after this message.

    The week of look-back is what makes ``prev_*`` right for the period's first messages: anything older is
    more than 12 h away, so it could not change ``attempt`` (and a customer message after a week of silence
    counts as a new customer turn).
    """

    m = Message
    order = (m.occurred_at, m.id)
    after: dict[str, Any] = {"partition_by": m.conversation_id, "order_by": order, "rows": (1, None)}
    manual = and_(m.direction.in_(OUTBOUND), m.sent_by_user_id.is_not(None))
    base = (
        select(
            m.id,
            m.conversation_id,
            m.direction,
            m.status,
            m.occurred_at,
            m.campaign_id,
            m.template_id,
            m.template_variant_id,
            m.sent_by_user_id,
            func.lag(m.direction).over(partition_by=m.conversation_id, order_by=order).label("prev_dir"),
            func.lag(m.occurred_at).over(partition_by=m.conversation_id, order_by=order).label("prev_at"),
            func.min(case((m.direction.in_(INBOUND), m.occurred_at))).over(**after).label("next_in_at"),
            func.min(case((manual, m.occurred_at))).over(**after).label("next_manual_at"),
        )
        .where(m.status != "failed", m.occurred_at >= period.start - timedelta(days=LOOKBACK_DAYS))
        .subquery("rep_tl0")
    )
    attempt = and_(
        base.c.direction.in_(OUTBOUND),
        or_(
            base.c.prev_dir.is_(None),
            base.c.prev_dir.in_(INBOUND),
            func.julianday(base.c.occurred_at) - func.julianday(base.c.prev_at) >= ATTEMPT_GAP_DAYS,
        ),
    )
    return select(
        base,
        case((attempt, 1), else_=0).label("attempt"),
        func.min(case((attempt, base.c.occurred_at)))
        .over(partition_by=base.c.conversation_id, order_by=(base.c.occurred_at, base.c.id), rows=(1, None))
        .label("next_attempt_at"),
    ).subquery("rep_tl")


def answered(t: Subquery) -> ColumnElement[bool]:
    """The customer wrote after this message and before our next attempt, so a reply that only came after a
    later follow-up is credited to the follow-up."""

    return and_(
        t.c.next_in_at.is_not(None),
        or_(t.c.next_attempt_at.is_(None), t.c.next_in_at < t.c.next_attempt_at),
    )


def user_names(session: Session, ids: set[str]) -> dict[str, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return dict(session.execute(select(User.id, User.name).where(User.id.in_(ids))).all())


# --------------------------------------------------------------------------------------------------------
# Building blocks: per-company and per-recipient progress
# --------------------------------------------------------------------------------------------------------
def demo_stage_ids(session: Session) -> list[str]:
    """Stages at or after «عرض/ديمو» (by sort order, per pipeline) plus every won stage; lost stages never.

    A pipeline without a stage named like «ديمو»/«demo» uses its first open stage with probability >= 60.
    """

    rows = session.execute(
        select(
            PipelineStage.id,
            PipelineStage.pipeline_id,
            PipelineStage.name,
            PipelineStage.sort_order,
            PipelineStage.probability,
            PipelineStage.is_won,
            PipelineStage.is_lost,
        )
    ).all()
    by_pipeline: dict[str, list[Any]] = defaultdict(list)
    for row in rows:
        by_pipeline[row.pipeline_id].append(row)
    ids: list[str] = []
    for stages in by_pipeline.values():
        open_stages = [r for r in stages if not r.is_won and not r.is_lost]
        named = [r.sort_order for r in open_stages if _is_demo_name(r.name)]
        fallback = [r.sort_order for r in open_stages if (r.probability or 0) >= 60]
        threshold = min(named) if named else (min(fallback) if fallback else None)
        for r in stages:
            if r.is_lost:
                continue
            if r.is_won or (threshold is not None and r.sort_order >= threshold):
                ids.append(r.id)
    return ids


def _is_demo_name(name: str | None) -> bool:
    text = (name or "").lower()
    return "ديمو" in text or "demo" in text


def _deal_flags(demo_ids: Sequence[str]) -> Subquery:
    """Per company: won / lost / reached-demo flags over its deals (a lost deal counts as demo when its stage
    history shows it got there)."""

    a = aliased(Activity)
    history = select(a.deal_id).where(
        a.kind == "stage_change",
        a.deal_id.is_not(None),
        a.payload_json["to_stage_id"].as_string().in_(list(demo_ids)),
    )
    reached = or_(Deal.won_at.is_not(None), Deal.stage_id.in_(list(demo_ids)), Deal.id.in_(history))
    return (
        select(
            Deal.company_id.label("company_id"),
            func.max(case((Deal.won_at.is_not(None), 1), else_=0)).label("won"),
            func.max(case((Deal.lost_at.is_not(None), 1), else_=0)).label("lost"),
            func.max(case((reached, 1), else_=0)).label("demo"),
        )
        .group_by(Deal.company_id)
        .subquery("rep_deals")
    )


def _quote_flags() -> Subquery:
    return (
        select(Deal.company_id.label("company_id"))
        .select_from(Quote)
        .join(Deal, Deal.id == Quote.deal_id)
        .group_by(Deal.company_id)
        .subquery("rep_quotes")
    )


def _company_messages(f: Filters) -> Subquery:
    """One pass over the messages, per company: the first outbound message in the period (``first_sent``),
    the best receipt of the period's outbound messages (1 sent, 2 delivered, 3 read), the last inbound one."""

    m, c = Message, Conversation
    out_ok = and_(sent_ok(m), in_period(m.occurred_at, f.period))
    if f.campaign_id:
        out_ok = and_(out_ok, m.campaign_id == f.campaign_id)
    receipt = case((m.status.in_(READ_STATUSES), 3), (m.status == "delivered", 2), else_=1)
    return (
        select(
            c.company_id.label("company_id"),
            func.min(case((out_ok, m.occurred_at))).label("first_sent"),
            func.max(case((out_ok, receipt))).label("receipt"),
            func.max(case((m.direction.in_(INBOUND), m.occurred_at))).label("last_in"),
        )
        .select_from(m)
        .join(c, c.id == m.conversation_id)
        .where(c.company_id.is_not(None), *message_scope(m, f, campaign=None))
        .group_by(c.company_id)
        .subquery("rep_msgs")
    )


def _company_intent() -> Subquery:
    c = Conversation
    return (
        select(
            c.company_id.label("company_id"),
            func.max(case((c.ai_intent_latest.in_(INTERESTED_INTENTS), 1), else_=0)).label("flag"),
        )
        .where(c.company_id.is_not(None))
        .group_by(c.company_id)
        .subquery("rep_intent")
    )


def _company_progress(session: Session, f: Filters, key_col: Any) -> Subquery:
    """One row per active company: ``key``, ``rank`` (furthest funnel step reached), ``lost``."""

    msgs = _company_messages(f)
    intent = _company_intent()
    deals = _deal_flags(demo_stage_ids(session))
    quotes = _quote_flags()
    rank = case(
        (msgs.c.first_sent.is_(None), RANK["targeted"]),
        (deals.c.won == 1, RANK["won"]),
        (quotes.c.company_id.is_not(None), RANK["quote"]),
        (deals.c.demo == 1, RANK["demo"]),
        (intent.c.flag == 1, RANK["interested"]),
        (msgs.c.last_in > msgs.c.first_sent, RANK["replied"]),
        else_=msgs.c.receipt,
    )
    lost = case((and_(msgs.c.first_sent.is_not(None), deals.c.lost == 1, deals.c.won == 0), 1), else_=0)
    return (
        select(key_col.label("key"), rank.label("rank"), lost.label("lost"))
        .select_from(Company)
        .outerjoin(msgs, msgs.c.company_id == Company.id)
        .outerjoin(intent, intent.c.company_id == Company.id)
        .outerjoin(deals, deals.c.company_id == Company.id)
        .outerjoin(quotes, quotes.c.company_id == Company.id)
        .where(Company.is_archived.is_(False), *company_scope(f))
        .subquery("rep_rows")
    )


def _recipient_progress(session: Session, f: Filters, group_by: str) -> Subquery:
    """One row per campaign recipient (not excluded) whose send time (else planned/created time) falls in the
    period: ``key`` (campaign or variant), ``rank``, ``lost``."""

    r, m, c = CampaignRecipient, Message, Conversation
    deals = _deal_flags(demo_stage_ids(session))
    quotes = _quote_flags()
    sent = and_(m.id.is_not(None), m.status != "failed")
    rank = case(
        (or_(m.id.is_(None), m.status == "failed"), RANK["targeted"]),
        (deals.c.won == 1, RANK["won"]),
        (quotes.c.company_id.is_not(None), RANK["quote"]),
        (deals.c.demo == 1, RANK["demo"]),
        (c.ai_intent_latest.in_(INTERESTED_INTENTS), RANK["interested"]),
        (r.status.in_(REPLIED_RECIPIENT_STATES), RANK["replied"]),
        (or_(m.status.in_(READ_STATUSES), r.status == "read"), RANK["read"]),
        (or_(m.status == "delivered", r.status == "delivered"), RANK["delivered"]),
        else_=RANK["sent"],
    )
    lost = case((and_(sent, deals.c.lost == 1, deals.c.won == 0), 1), else_=0)
    key = r.campaign_id if group_by == "campaign" else func.coalesce(r.variant_id, m.template_variant_id)
    when = func.coalesce(m.occurred_at, r.send_at, r.created_at)
    stmt = (
        select(key.label("key"), rank.label("rank"), lost.label("lost"))
        .select_from(r)
        .outerjoin(m, m.id == r.message_id)
        .outerjoin(c, c.id == m.conversation_id)
        .outerjoin(deals, deals.c.company_id == r.company_id)
        .outerjoin(quotes, quotes.c.company_id == r.company_id)
        .where(r.status != "excluded", when >= f.period.start, when < f.period.end)
    )
    if f.campaign_id:
        stmt = stmt.where(r.campaign_id == f.campaign_id)
    if f.account_id:
        stmt = stmt.where(c.wa_account_id == f.account_id)
    if f.owner_user_id:
        co = aliased(Company)
        stmt = stmt.where(r.company_id.in_(select(co.id).where(co.owner_user_id == f.owner_user_id)))
    return stmt.subquery("rep_rows")


def _first_contacts(f: Filters) -> Subquery:
    """Conversations whose first outbound message (failed ones ignored) falls in the period."""

    m = Message
    first = func.min(m.occurred_at)
    return (
        select(m.conversation_id.label("cid"), first.label("first_out"))
        .where(sent_ok(m), *message_scope(m, f))
        .group_by(m.conversation_id)
        .having(and_(first >= f.period.start, first < f.period.end))
        .subquery("rep_first")
    )


def _first_reply_pairs(f: Filters) -> Subquery:
    """Per conversation started in the period: ``first_out`` and the customer's first reply ``first_in``
    (NULL while unanswered)."""

    first = _first_contacts(f)
    q = aliased(Message)
    return (
        select(first.c.cid, first.c.first_out, func.min(q.occurred_at).label("first_in"))
        .select_from(first)
        .outerjoin(
            q,
            and_(
                q.conversation_id == first.c.cid,
                q.direction.in_(INBOUND),
                q.occurred_at > first.c.first_out,
            ),
        )
        .group_by(first.c.cid, first.c.first_out)
        .subquery("rep_pairs")
    )


# --------------------------------------------------------------------------------------------------------
# 1. Overview
# --------------------------------------------------------------------------------------------------------
def overview(session: Session, f: Filters) -> s.OverviewOut:
    p = f.period
    companies_total = as_int(
        session.scalar(
            select(func.count(Company.id)).where(Company.is_archived.is_(False), *company_scope(f))
        )
    )

    msgs = _company_messages(f)
    contacted, replied = session.execute(
        select(
            func.count(msgs.c.first_sent),
            func.count(case((msgs.c.last_in > msgs.c.first_sent, 1))),
        )
        .select_from(msgs)
        .join(Company, Company.id == msgs.c.company_id)
        .where(Company.is_archived.is_(False), *company_scope(f))
    ).one()

    pairs = _first_reply_pairs(f)
    avg_first = session.scalar(select(func.avg(minutes_between(pairs.c.first_in, pairs.c.first_out))))

    conv_conds: list[ColumnElement[bool]] = [Conversation.state.in_(OPEN_CONVERSATION_STATES)]
    conv_conds += _conversation_scope(f)
    conversations_open = as_int(session.scalar(select(func.count(Conversation.id)).where(*conv_conds)))

    owner = [Deal.owner_user_id == f.owner_user_id] if f.owner_user_id else []
    deals_open, open_value = session.execute(
        select(func.count(Deal.id), func.sum(Deal.value_sar)).where(
            Deal.won_at.is_(None), Deal.lost_at.is_(None), *owner
        )
    ).one()
    won_count, won_value = session.execute(
        select(func.count(Deal.id), func.sum(Deal.value_sar)).where(in_period(Deal.won_at, p), *owner)
    ).one()

    running = select(func.count(Campaign.id)).where(Campaign.status == "running")
    if f.campaign_id:
        running = running.where(Campaign.id == f.campaign_id)
    campaigns_running = as_int(session.scalar(running))

    m = Message
    sent_cond = and_(sent_ok(m), *message_scope(Message, Filters(p, campaign_id=f.campaign_id)))
    received_cond = and_(
        m.direction.in_(INBOUND),
        *message_scope(Message, Filters(p, campaign_id=f.campaign_id), campaign="conversation"),
    )
    sent_n, received_n = session.execute(
        select(func.sum(case((sent_cond, 1), else_=0)), func.sum(case((received_cond, 1), else_=0))).where(
            in_period(m.occurred_at, p), *message_scope(m, f, campaign=None)
        )
    ).one()
    messages_sent, messages_received = as_int(sent_n), as_int(received_n)

    opt_conds: list[ColumnElement[bool]] = [in_period(Contact.opted_out_at, p)]
    if f.owner_user_id:
        co = aliased(Company)
        opt_conds.append(Contact.company_id.in_(select(co.id).where(co.owner_user_id == f.owner_user_id)))
    if f.campaign_id:
        r = aliased(CampaignRecipient)
        opt_conds.append(Contact.id.in_(select(r.contact_id).where(r.campaign_id == f.campaign_id)))
    opt_outs = as_int(session.scalar(select(func.count(Contact.id)).where(*opt_conds)))

    decisions = dict(
        session.execute(
            select(AiSuggestion.decision, func.count(AiSuggestion.id))
            .where(
                or_(
                    in_period(AiSuggestion.decided_at, p),
                    and_(AiSuggestion.decision == "pending", in_period(AiSuggestion.created_at, p)),
                )
            )
            .group_by(AiSuggestion.decision)
        ).all()
    )
    accepted, edited, rejected = (as_int(decisions.get(k)) for k in ("accepted", "edited", "rejected"))
    suggestions = s.SuggestionCounts(
        accepted=accepted,
        edited=edited,
        rejected=rejected,
        pending=as_int(decisions.get("pending")),
        acceptance_rate=rate(accepted + edited, accepted + edited + rejected),
    )

    intent_rows = session.execute(
        select(Conversation.ai_intent_latest, func.count(Conversation.id).label("n"))
        .where(
            Conversation.ai_intent_latest.is_not(None),
            in_period(Conversation.last_inbound_at, p),
            *_conversation_scope(f),
        )
        .group_by(Conversation.ai_intent_latest)
        .order_by(func.count(Conversation.id).desc(), Conversation.ai_intent_latest)
        .limit(TOP_INTENTS)
    ).all()

    return s.OverviewOut(
        period=p.out(),
        filters=f.out(),
        companies_total=companies_total,
        contacted_companies=as_int(contacted),
        replied_companies=as_int(replied),
        reply_rate=rate(as_int(replied), as_int(contacted)),
        avg_first_reply_minutes=round(float(avg_first), 1) if avg_first is not None else None,
        conversations_open=conversations_open,
        deals_open=as_int(deals_open),
        deals_open_value_sar=money(open_value),
        deals_won=s.CountValue(count=as_int(won_count), value_sar=money(won_value)),
        campaigns_running=campaigns_running,
        messages_sent=messages_sent,
        messages_received=messages_received,
        opt_outs=opt_outs,
        ai_suggestions=suggestions,
        top_intents=[
            s.IntentCount(intent=i, label_ar=INTENT_AR.get(i, i), count=as_int(n)) for i, n in intent_rows
        ],
    )


def _conversation_scope(f: Filters) -> list[ColumnElement[bool]]:
    conds: list[ColumnElement[bool]] = []
    if f.account_id:
        conds.append(Conversation.wa_account_id == f.account_id)
    if f.owner_user_id:
        co = aliased(Company)
        conds.append(Conversation.company_id.in_(select(co.id).where(co.owner_user_id == f.owner_user_id)))
    if f.campaign_id:
        cm = aliased(Message)
        conds.append(Conversation.id.in_(select(cm.conversation_id).where(cm.campaign_id == f.campaign_id)))
    return conds


# --------------------------------------------------------------------------------------------------------
# 2. Funnel
# --------------------------------------------------------------------------------------------------------
def funnel(session: Session, f: Filters, group_by: str) -> s.FunnelOut:
    if group_by not in FUNNEL_GROUPS:
        raise AppError("invalid_group_by", "تجميع غير مدعوم", 422, {"allowed": list(FUNNEL_GROUPS)})
    if group_by in ("campaign", "variant"):
        rows_q = _recipient_progress(session, f, group_by)
        unit = "recipient"
    else:
        key_col = {
            "audit_class": Company.audit_class,
            "city": func.nullif(func.trim(Company.city), ""),
            "owner": Company.owner_user_id,
        }[group_by]
        rows_q = _company_progress(session, f, key_col)
        unit = "company"
    cols = [func.count().label("targeted")]
    cols += [func.sum(case((rows_q.c.rank >= RANK[st], 1), else_=0)).label(st) for st in STEPS[1:]]
    cols.append(func.sum(rows_q.c.lost).label("lost"))
    result = session.execute(select(rows_q.c.key, *cols).group_by(rows_q.c.key)).all()

    labels = _funnel_labels(session, group_by, {row.key for row in result if row.key})
    rows = [
        _funnel_row(row.key, labels.get(row.key) if row.key else None, group_by, row._mapping)
        for row in result
    ]
    if group_by == "audit_class":
        rows.sort(key=lambda x: (CLASS_ORDER.get(x.key or "", 99), x.label))
    else:
        rows.sort(key=lambda x: (-x.targeted, x.key is None, x.label))
    totals = {k: sum(getattr(r, k) for r in rows) for k in (*STEPS, "lost")}
    return s.FunnelOut(
        period=f.period.out(),
        filters=f.out(),
        group_by=group_by,
        unit=unit,
        steps=list(STEPS),
        rows=rows,
        total=_funnel_row(None, "الإجمالي", group_by, totals),
    )


def _funnel_labels(session: Session, group_by: str, keys: set[str]) -> dict[str, str]:
    if not keys:
        return {}
    if group_by == "owner":
        return user_names(session, keys)
    if group_by == "campaign":
        return dict(session.execute(select(Campaign.id, Campaign.name).where(Campaign.id.in_(keys))).all())
    if group_by == "variant":
        rows = session.execute(
            select(TemplateVariant.id, TemplateVariant.label, Template.name)
            .join(Template, Template.id == TemplateVariant.template_id)
            .where(TemplateVariant.id.in_(keys))
        ).all()
        return {vid: f"{tname} · {label}" for vid, label, tname in rows}
    return {k: k for k in keys}


def _funnel_row(key: str | None, label: str | None, group_by: str, values: Any) -> s.FunnelRow:
    counts = {k: as_int(values[k]) for k in (*STEPS, "lost")}
    if label is None:
        if key is None:
            label = NONE_LABELS[group_by]
        elif group_by == "owner":
            label = UNKNOWN_USER
        elif group_by == "campaign":
            label = NO_CAMPAIGN
        else:
            label = key
    conversion = {st: pct(counts[st], counts[STEPS[i]]) for i, st in enumerate(STEPS[1:])}
    return s.FunnelRow(
        key=key,
        label=label,
        **counts,
        conversion_pct=conversion,
        overall_pct=pct(counts["won"], counts["sent"]),
    )


# --------------------------------------------------------------------------------------------------------
# 3. Reply heatmap
# --------------------------------------------------------------------------------------------------------
def heatmap(session: Session, f: Filters, min_n: int = MIN_VARIANT_SENDS) -> s.HeatmapOut:
    """Outbound *attempts* (see ``is_attempt``) by Riyadh weekday x hour, and how many of them the customer
    answered before the next attempt. Rates are per send slot, i.e. "when to send"."""

    t = timeline(f.period)
    turns = (
        select(
            cast(local_part("%w", t.c.occurred_at), Integer).label("wd"),
            cast(local_part("%H", t.c.occurred_at), Integer).label("hr"),
            case((answered(t), 1), else_=0).label("replied"),
        )
        .where(t.c.attempt == 1, in_period(t.c.occurred_at, f.period), *message_scope(t.c, f))
        .subquery("rep_turns")
    )
    grid = session.execute(
        select(turns.c.wd, turns.c.hr, func.count(), func.sum(turns.c.replied)).group_by(
            turns.c.wd, turns.c.hr
        )
    ).all()
    sent = [[0] * 24 for _ in range(7)]
    replies = [[0] * 24 for _ in range(7)]
    for wd, hr, n, rep in grid:
        sent[int(wd)][int(hr)] = as_int(n)
        replies[int(wd)][int(hr)] = as_int(rep)
    rates = [[rate(replies[d][h], sent[d][h]) for h in range(24)] for d in range(7)]
    cells = [
        s.HeatCell(
            weekday=d,
            weekday_ar=WEEKDAYS_AR[d],
            hour=h,
            rate=rates[d][h] or 0.0,
            n=sent[d][h],
            replies=replies[d][h],
        )
        for d in range(7)
        for h in range(24)
        if sent[d][h] >= min_n
    ]
    cells.sort(key=lambda c: (-c.rate, -c.n, c.weekday, c.hour))
    total_sent = sum(map(sum, sent))
    total_replies = sum(map(sum, replies))
    return s.HeatmapOut(
        period=f.period.out(),
        filters=f.out(),
        weekdays_ar=list(WEEKDAYS_AR),
        sent=sent,
        replies=replies,
        reply_rate=rates,
        best_hours=cells[:5],
        min_n=min_n,
        total_sent=total_sent,
        total_replies=total_replies,
        reply_rate_total=rate(total_replies, total_sent),
    )


# --------------------------------------------------------------------------------------------------------
# 4. Campaigns
# --------------------------------------------------------------------------------------------------------
def campaigns(session: Session, f: Filters) -> s.CampaignsOut:
    """Campaigns launched (or, never launched, created) in the period, plus every scheduled/running/paused
    one; the figures of a campaign cover its whole life."""

    when = func.coalesce(Campaign.launched_at, Campaign.created_at)
    stmt = select(Campaign)
    if f.campaign_id:
        stmt = stmt.where(Campaign.id == f.campaign_id)
    else:
        stmt = stmt.where(or_(in_period(when, f.period), Campaign.status.in_(ACTIVE_CAMPAIGN_STATES)))
    rows = list(session.scalars(stmt.order_by(when.desc(), Campaign.id)))
    if not rows:
        return s.CampaignsOut(period=f.period.out(), filters=f.out(), campaigns=[])
    ids = [c.id for c in rows]

    r, m = CampaignRecipient, Message
    counts: dict[str, dict[str, int]] = defaultdict(dict)
    for cid, status, n in session.execute(
        select(r.campaign_id, r.status, func.count(r.id))
        .where(r.campaign_id.in_(ids))
        .group_by(r.campaign_id, r.status)
    ):
        counts[cid][status] = as_int(n)

    sent = and_(m.id.is_not(None), m.status != "failed")
    delivered = and_(
        sent,
        or_(
            m.status.in_(("delivered", *READ_STATUSES)),
            r.status.in_(("delivered", "read", *REPLIED_RECIPIENT_STATES)),
        ),
    )
    read = and_(sent, or_(m.status.in_(READ_STATUSES), r.status.in_(("read", *REPLIED_RECIPIENT_STATES))))
    variant_key = func.coalesce(r.variant_id, m.template_variant_id)
    per_variant = session.execute(
        select(
            r.campaign_id,
            variant_key.label("variant_id"),
            func.sum(case((sent, 1), else_=0)).label("sent"),
            func.sum(case((delivered, 1), else_=0)).label("delivered"),
            func.sum(case((read, 1), else_=0)).label("read"),
            func.sum(case((and_(sent, r.status.in_(REPLIED_RECIPIENT_STATES)), 1), else_=0)).label("replied"),
            func.sum(case((and_(sent, r.status == "opted_out"), 1), else_=0)).label("opted_out"),
            func.sum(case((r.status == "failed", 1), else_=0)).label("failed"),
        )
        .select_from(r)
        .outerjoin(m, m.id == r.message_id)
        .where(r.campaign_id.in_(ids), r.status != "excluded")
        .group_by(r.campaign_id, variant_key)
    ).all()
    variant_ids = {row.variant_id for row in per_variant if row.variant_id}
    variant_labels = (
        dict(
            session.execute(
                select(TemplateVariant.id, TemplateVariant.label).where(TemplateVariant.id.in_(variant_ids))
            ).all()
        )
        if variant_ids
        else {}
    )
    by_campaign: dict[str, list[Any]] = defaultdict(list)
    for row in per_variant:
        by_campaign[row.campaign_id].append(row)

    q = aliased(Message)
    per_recipient = (
        select(
            r.campaign_id.label("campaign_id"),
            r.id.label("rid"),
            m.occurred_at.label("sent_at"),
            func.min(q.occurred_at).label("first_in"),
        )
        .select_from(r)
        .join(m, m.id == r.message_id)
        .join(
            q,
            and_(
                q.conversation_id == m.conversation_id,
                q.direction.in_(INBOUND),
                q.occurred_at > m.occurred_at,
            ),
        )
        .where(r.campaign_id.in_(ids), m.status != "failed")
        .group_by(r.campaign_id, r.id, m.occurred_at)
        .subquery("rep_campaign_first")
    )
    first_reply = dict(
        session.execute(
            select(
                per_recipient.c.campaign_id,
                func.avg(minutes_between(per_recipient.c.first_in, per_recipient.c.sent_at)),
            ).group_by(per_recipient.c.campaign_id)
        ).all()
    )
    template_ids = {c.template_id for c in rows if c.template_id}
    template_names = (
        dict(session.execute(select(Template.id, Template.name).where(Template.id.in_(template_ids))).all())
        if template_ids
        else {}
    )

    out = []
    for c in rows:
        variants = [
            s.VariantStats(
                variant_id=v.variant_id,
                label=variant_labels.get(v.variant_id, BASE_TEXT) if v.variant_id else BASE_TEXT,
                sent=as_int(v.sent),
                replied=as_int(v.replied),
                opted_out=as_int(v.opted_out),
                reply_rate=rate(as_int(v.replied), as_int(v.sent)),
            )
            for v in by_campaign.get(c.id, [])
        ]
        variants.sort(key=lambda v: v.label)
        total = {
            k: sum(as_int(getattr(v, k)) for v in by_campaign.get(c.id, []))
            for k in ("sent", "delivered", "read", "replied", "opted_out", "failed")
        }
        eligible = [v for v in variants if v.sent >= MIN_VARIANT_SENDS]
        best = max(eligible, key=lambda v: (v.reply_rate or 0.0, v.sent), default=None)
        status_counts = counts.get(c.id, {})
        avg = first_reply.get(c.id)
        out.append(
            s.CampaignRow(
                id=c.id,
                name=c.name,
                status=c.status,
                template_id=c.template_id,
                template_name=template_names.get(c.template_id) if c.template_id else None,
                created_at=c.created_at,
                launched_at=c.launched_at,
                recipients=sum(n for st, n in status_counts.items() if st != "excluded"),
                counts=status_counts,
                **total,
                reply_rate=rate(total["replied"], total["sent"]),
                opt_out_rate=rate(total["opted_out"], total["sent"]),
                best_variant=best,
                variants=variants,
                avg_first_reply_minutes=round(float(avg), 1) if avg is not None else None,
            )
        )
    return s.CampaignsOut(period=f.period.out(), filters=f.out(), campaigns=out)


# --------------------------------------------------------------------------------------------------------
# 5. Templates
# --------------------------------------------------------------------------------------------------------
def templates(session: Session, f: Filters) -> s.TemplatesOut:
    """Every template, with its outbound messages in the period by variant; ``last_used_at`` is all-time."""

    t, c = timeline(f.period), Conversation
    replied = answered(t)
    stats = session.execute(
        select(
            t.c.template_id,
            t.c.template_variant_id,
            func.count(t.c.id).label("sent"),
            func.sum(case((replied, 1), else_=0)).label("replied"),
            func.sum(case((and_(replied, c.state == "opted_out"), 1), else_=0)).label("opted_out"),
        )
        .select_from(t)
        .join(c, c.id == t.c.conversation_id)
        .where(
            t.c.direction.in_(OUTBOUND),
            t.c.template_id.is_not(None),
            in_period(t.c.occurred_at, f.period),
            *message_scope(t.c, f),
        )
        .group_by(t.c.template_id, t.c.template_variant_id)
    ).all()
    m = Message
    last_used = {
        (tid, vid): at
        for tid, vid, at in session.execute(
            select(m.template_id, m.template_variant_id, func.max(m.occurred_at))
            .where(sent_ok(m), m.template_id.is_not(None))
            .group_by(m.template_id, m.template_variant_id)
        ).all()
    }
    by_key = {(row.template_id, row.template_variant_id): row for row in stats}
    variants_of: dict[str, list[TemplateVariant]] = defaultdict(list)
    for v in session.scalars(select(TemplateVariant).order_by(TemplateVariant.label, TemplateVariant.id)):
        variants_of[v.template_id].append(v)

    out = []
    for t in session.scalars(select(Template).order_by(Template.name, Template.id)):
        known = variants_of.get(t.id, [])
        keys: list[tuple[str | None, str]] = [(v.id, v.label) for v in known]
        if not known or (t.id, None) in by_key or (t.id, None) in last_used:
            keys.insert(0, (None, BASE_TEXT))
        rows = []
        for vid, label in keys:
            row = by_key.get((t.id, vid))
            sent_n = as_int(row.sent) if row else 0
            replied_n = as_int(row.replied) if row else 0
            rows.append(
                s.TemplateVariantRow(
                    variant_id=vid,
                    label=label,
                    sent=sent_n,
                    replied=replied_n,
                    reply_rate=rate(replied_n, sent_n),
                    opted_out=as_int(row.opted_out) if row else 0,
                    last_used_at=last_used.get((t.id, vid)),
                )
            )
        sent_t = sum(v.sent for v in rows)
        replied_t = sum(v.replied for v in rows)
        used = [v.last_used_at for v in rows if v.last_used_at is not None]
        out.append(
            s.TemplateRow(
                template_id=t.id,
                name=t.name,
                purpose=t.purpose,
                is_active=t.is_active,
                sent=sent_t,
                replied=replied_t,
                reply_rate=rate(replied_t, sent_t),
                opted_out=sum(v.opted_out for v in rows),
                last_used_at=max(used) if used else None,
                variants=rows,
            )
        )
    return s.TemplatesOut(period=f.period.out(), filters=f.out(), templates=out)


# --------------------------------------------------------------------------------------------------------
# 6. Activity per user / shift / day
# --------------------------------------------------------------------------------------------------------
ACTIVITY_METRICS = (
    "messages_sent",
    "replies_handled",
    "tasks_completed",
    "calls_logged",
    "activities_total",
    "suggestions_accepted",
    "suggestions_edited",
    "suggestions_rejected",
)


def _activity_sources(f: Filters) -> dict[str, Subquery]:
    """Each source yields one row per event: ``uid`` (who) and ``at`` (when)."""

    m = Message
    manual = and_(
        m.direction.in_(OUTBOUND),
        m.status != "failed",
        m.sent_by_user_id.is_not(None),
        m.campaign_id.is_(None),
        m.sequence_step_id.is_(None),
    )
    account = message_scope(m, Filters(f.period, account_id=f.account_id), campaign=None)
    msg_cols = (m.sent_by_user_id.label("uid"), m.occurred_at.label("at"))
    act_cols = (Activity.actor_user_id.label("uid"), Activity.occurred_at.label("at"))
    sug_cols = (AiSuggestion.decided_by.label("uid"), AiSuggestion.decided_at.label("at"))
    sources = {
        "messages_sent": select(*msg_cols).where(manual, *account),
        "replies_handled": select(*msg_cols).where(
            manual, func.coalesce(previous_direction(m), OUTBOUND[0]).in_(INBOUND), *account
        ),
        "tasks_completed": select(*act_cols).where(
            Activity.kind == "task_done", Activity.actor_user_id.is_not(None)
        ),
        "calls_logged": select(*act_cols).where(Activity.kind == "call", Activity.actor_user_id.is_not(None)),
        "activities_total": select(*act_cols).where(Activity.actor_user_id.is_not(None)),
    }
    for decision in ("accepted", "edited", "rejected"):
        sources[f"suggestions_{decision}"] = select(*sug_cols).where(
            AiSuggestion.decision == decision,
            AiSuggestion.decided_by.is_not(None),
            AiSuggestion.decided_at.is_not(None),
        )
    return {k: q.subquery(f"rep_{k}") for k, q in sources.items()}


def _overlap_hours(a0: datetime, a1: datetime, b0: datetime, b1: datetime) -> float:
    seconds = (min(a1, b1) - max(a0, b0)).total_seconds()
    return max(0.0, seconds) / 3600.0


def activity(session: Session, f: Filters, group_by: str, now: datetime | None = None) -> s.ActivityOut:
    """``owner_user_id`` narrows the report to that user; ``account_id`` applies to messages."""

    if group_by not in ACTIVITY_GROUPS:
        raise AppError("invalid_group_by", "تجميع غير مدعوم", 422, {"allowed": list(ACTIVITY_GROUPS)})
    now = now or now_utc()
    p = f.period
    sources = _activity_sources(f)
    user = f.owner_user_id
    metrics: dict[str, dict[str, int]] = defaultdict(dict)  # key -> metric -> n

    shifts_q = select(Shift.id, Shift.user_id, Shift.started_at, Shift.ended_at).where(
        Shift.started_at < p.end, or_(Shift.ended_at.is_(None), Shift.ended_at > p.start)
    )
    if user:
        shifts_q = shifts_q.where(Shift.user_id == user)
    shifts = session.execute(shifts_q.order_by(Shift.started_at, Shift.id)).all()

    if group_by == "shift":
        ids = [sh.id for sh in shifts]
        now_lit = literal(now, UTCDateTime())
        for name, src in sources.items():
            if not ids:
                break
            q = (
                select(Shift.id, func.count())
                .select_from(Shift)
                .join(
                    src,
                    and_(
                        src.c.uid == Shift.user_id,
                        src.c.at >= Shift.started_at,
                        src.c.at < func.coalesce(Shift.ended_at, now_lit),
                    ),
                )
                .where(Shift.id.in_(ids))
                .group_by(Shift.id)
            )
            for key, n in session.execute(q):
                metrics[key][name] = as_int(n)
    else:
        for name, src in sources.items():
            key_col = src.c.uid if group_by == "user" else local_part("%Y-%m-%d", src.c.at)
            q = select(key_col, func.count()).where(in_period(src.c.at, p))
            if user:
                q = q.where(src.c.uid == user)
            for key, n in session.execute(q.group_by(key_col)):
                metrics[key][name] = as_int(n)

    hours: dict[str, float] = defaultdict(float)
    rows: list[s.ActivityRow] = []
    if group_by == "user":
        for sh in shifts:
            hours[sh.user_id] += _overlap_hours(sh.started_at, sh.ended_at or now, p.start, p.end)
        users_q = select(User.id, User.name, User.is_active).order_by(User.name, User.id)
        if user:
            users_q = users_q.where(User.id == user)
        known = set()
        for uid, name, is_active in session.execute(users_q):
            known.add(uid)
            if is_active or metrics.get(uid) or hours.get(uid):
                rows.append(
                    _activity_row(
                        uid, name, metrics.get(uid, {}), hours.get(uid, 0.0), user_id=uid, user_name=name
                    )
                )
        for uid in sorted(k for k in metrics if k not in known):
            rows.append(_activity_row(uid, UNKNOWN_USER, metrics[uid], 0.0, user_id=uid))
    elif group_by == "shift":
        names = user_names(session, {sh.user_id for sh in shifts})
        for sh in shifts:
            end = sh.ended_at or now
            local_start = sh.started_at.astimezone(RIYADH)
            label = f"{names.get(sh.user_id, UNKNOWN_USER)} · {local_start:%Y-%m-%d %H:%M}"
            rows.append(
                _activity_row(
                    sh.id,
                    label,
                    metrics.get(sh.id, {}),
                    _overlap_hours(sh.started_at, end, sh.started_at, end),
                    user_id=sh.user_id,
                    user_name=names.get(sh.user_id, UNKNOWN_USER),
                    started_at=sh.started_at,
                    ended_at=sh.ended_at,
                )
            )
    else:
        day = p.date_from
        while day <= p.date_to:
            d0 = datetime.combine(day, dtime.min, tzinfo=RIYADH).astimezone(UTC)
            d1 = d0 + timedelta(days=1)
            key = day.isoformat()
            h = sum(_overlap_hours(sh.started_at, sh.ended_at or now, d0, d1) for sh in shifts)
            rows.append(_activity_row(key, key, metrics.get(key, {}), h))
            day += timedelta(days=1)

    total = _activity_row(None, "الإجمالي", {}, 0.0)
    for r in rows:
        for k in ACTIVITY_METRICS:
            setattr(total, k, getattr(total, k) + getattr(r, k))
        total.shift_hours += r.shift_hours
    total.shift_hours = round(total.shift_hours, 2)
    return s.ActivityOut(period=p.out(), filters=f.out(), group_by=group_by, rows=rows, total=total)


def _activity_row(
    key: str | None, label: str, values: dict[str, int], hours: float, **extra: Any
) -> s.ActivityRow:
    return s.ActivityRow(
        key=key,
        label=label,
        **{k: as_int(values.get(k)) for k in ACTIVITY_METRICS},
        shift_hours=round(hours, 2),
        **extra,
    )


# --------------------------------------------------------------------------------------------------------
# 7. Pipeline
# --------------------------------------------------------------------------------------------------------
def pipeline(session: Session, f: Filters, pipeline_id: str | None = None) -> s.PipelineOut:
    p = f.period
    if pipeline_id:
        pipe = session.get(Pipeline, pipeline_id)
        if pipe is None:
            raise not_found("خط المبيعات", {"pipeline_id": pipeline_id})
    else:
        pipe = session.scalar(
            select(Pipeline).order_by(Pipeline.is_default.desc(), Pipeline.sort_order, Pipeline.created_at)
        )
    owner = [Deal.owner_user_id == f.owner_user_id] if f.owner_user_id else []
    weighted = func.coalesce(Deal.value_sar, 0.0) * func.coalesce(Deal.probability, 0) / 100.0
    is_open = and_(Deal.won_at.is_(None), Deal.lost_at.is_(None))

    stage_rows: list[s.StageRow] = []
    if pipe is not None:
        stages = list(
            session.scalars(
                select(PipelineStage)
                .where(PipelineStage.pipeline_id == pipe.id)
                .order_by(PipelineStage.sort_order, PipelineStage.created_at)
            )
        )
        in_pipe = Deal.pipeline_id == pipe.id
        open_by_stage = {
            sid: (n, v, w)
            for sid, n, v, w in session.execute(
                select(Deal.stage_id, func.count(Deal.id), func.sum(Deal.value_sar), func.sum(weighted))
                .where(is_open, in_pipe, *owner)
                .group_by(Deal.stage_id)
            )
        }
        won_by_stage = {
            sid: (n, v, v)
            for sid, n, v in session.execute(
                select(Deal.stage_id, func.count(Deal.id), func.sum(Deal.value_sar))
                .where(in_period(Deal.won_at, p), in_pipe, *owner)
                .group_by(Deal.stage_id)
            )
        }
        lost_by_stage = {
            sid: (n, v, 0.0)
            for sid, n, v in session.execute(
                select(Deal.stage_id, func.count(Deal.id), func.sum(Deal.value_sar))
                .where(in_period(Deal.lost_at, p), in_pipe, *owner)
                .group_by(Deal.stage_id)
            )
        }
        for st in stages:
            source = won_by_stage if st.is_won else lost_by_stage if st.is_lost else open_by_stage
            n, v, w = source.get(st.id, (0, 0.0, 0.0))
            stage_rows.append(
                s.StageRow(
                    stage_id=st.id,
                    name=st.name,
                    sort_order=st.sort_order,
                    probability=st.probability,
                    is_won=st.is_won,
                    is_lost=st.is_lost,
                    count=as_int(n),
                    value_sar=money(v),
                    weighted_sar=money(w),
                )
            )

    open_n, open_v, open_w = session.execute(
        select(func.count(Deal.id), func.sum(Deal.value_sar), func.sum(weighted)).where(is_open, *owner)
    ).one()
    won_n, won_v = session.execute(
        select(func.count(Deal.id), func.sum(Deal.value_sar)).where(in_period(Deal.won_at, p), *owner)
    ).one()
    lost_n, lost_v = session.execute(
        select(func.count(Deal.id), func.sum(Deal.value_sar)).where(in_period(Deal.lost_at, p), *owner)
    ).one()

    last_month = p.date_to.replace(day=1)
    first_month = last_month - relativedelta(months=5)
    months = [(first_month + relativedelta(months=i)).strftime("%Y-%m") for i in range(6)]
    window = Period(first_month, last_month + relativedelta(months=1) - timedelta(days=1))
    by_month: dict[str, dict[str, Any]] = {
        k: {"won_count": 0, "won_value_sar": 0.0, "lost_count": 0, "lost_value_sar": 0.0} for k in months
    }
    for kind, col in (("won", Deal.won_at), ("lost", Deal.lost_at)):
        month = local_part("%Y-%m", col)
        for key, n, v in session.execute(
            select(month, func.count(Deal.id), func.sum(Deal.value_sar))
            .where(in_period(col, window), *owner)
            .group_by(month)
        ):
            if key in by_month:
                by_month[key][f"{kind}_count"] = as_int(n)
                by_month[key][f"{kind}_value_sar"] = money(v)

    reason = func.coalesce(func.nullif(func.trim(Deal.lost_reason), ""), NO_REASON)
    lost_reasons = [
        s.LostReason(reason=r, count=as_int(n), value_sar=money(v))
        for r, n, v in session.execute(
            select(reason, func.count(Deal.id), func.sum(Deal.value_sar))
            .where(in_period(Deal.lost_at, p), *owner)
            .group_by(reason)
            .order_by(func.count(Deal.id).desc(), reason)
            .limit(TOP_LOST_REASONS)
        )
    ]
    avg_days = session.scalar(
        select(func.avg(func.julianday(Deal.won_at) - func.julianday(Deal.created_at))).where(
            in_period(Deal.won_at, p), *owner
        )
    )
    forecast_filters: dict[str, Any] = {}
    if f.owner_user_id:
        forecast_filters["owner_user_id"] = f.owner_user_id
    if pipeline_id:
        forecast_filters["pipeline_id"] = pipeline_id
    forecast = deals_service.forecast(session, months=3, **forecast_filters)

    return s.PipelineOut(
        period=p.out(),
        filters=f.out(),
        pipeline_id=pipe.id if pipe else None,
        pipeline_name=pipe.name if pipe else None,
        stages=stage_rows,
        open=s.CountValue(count=as_int(open_n), value_sar=money(open_v)),
        open_weighted_sar=money(open_w),
        won=s.CountValue(count=as_int(won_n), value_sar=money(won_v)),
        lost=s.CountValue(count=as_int(lost_n), value_sar=money(lost_v)),
        win_rate=rate(as_int(won_n), as_int(won_n) + as_int(lost_n)),
        by_month=[s.MonthRow(month=k, **v) for k, v in by_month.items()],
        lost_reasons=lost_reasons,
        avg_days_to_win=round(float(avg_days), 1) if avg_days is not None else None,
        forecast=forecast,
    )


# --------------------------------------------------------------------------------------------------------
# 8. Response times
# --------------------------------------------------------------------------------------------------------
def _distribution(session: Session, values: Any) -> s.Distribution:
    """One pass over ``values`` (a select of one column ``x``: minutes, NULL while unanswered): count,
    average, buckets and the median (``row_number`` over the answered rows)."""

    v = values.subquery("rep_values")
    ranked = select(
        v.c.x,
        func.row_number().over(partition_by=v.c.x.is_(None), order_by=v.c.x).label("rn"),
        func.count(v.c.x).over().label("cnt"),
    ).subquery("rep_ranked")
    x, rn, cnt = ranked.c.x, ranked.c.rn, ranked.c.cnt
    middle = and_(x.is_not(None), or_(rn == (cnt + 1) // 2, rn == (cnt + 2) // 2))
    bucket_cols = [
        func.sum(case((and_(x >= lo, x < hi) if hi is not None else x >= lo, 1), else_=0))
        for _, _, lo, hi in BUCKETS
    ]
    row = session.execute(
        select(
            func.count(), func.count(x), func.avg(x), func.avg(case((middle, x))), *bucket_cols
        ).select_from(ranked)
    ).one()
    total, count = as_int(row[0]), as_int(row[1])
    return s.Distribution(
        count=count,
        unanswered=total - count,
        avg_minutes=round(float(row[2]), 1) if row[2] is not None else None,
        median_minutes=round(float(row[3]), 1) if row[3] is not None else None,
        buckets=[
            s.Bucket(key=key, label_ar=label, count=as_int(row[4 + i]))
            for i, (key, label, _, _) in enumerate(BUCKETS)
        ],
    )


def response_times(session: Session, f: Filters) -> s.ResponseTimesOut:
    pairs = _first_reply_pairs(f)
    first_reply = _distribution(
        session, select(minutes_between(pairs.c.first_in, pairs.c.first_out).label("x"))
    )
    t = timeline(f.period)
    customer_turns = select(minutes_between(t.c.next_manual_at, t.c.occurred_at).label("x")).where(
        t.c.direction.in_(INBOUND),
        in_period(t.c.occurred_at, f.period),
        or_(t.c.prev_dir.is_(None), t.c.prev_dir.in_(OUTBOUND)),
        *message_scope(t.c, f, campaign="conversation"),
    )
    return s.ResponseTimesOut(
        period=f.period.out(),
        filters=f.out(),
        first_reply=first_reply,
        operator_reply=_distribution(session, customer_turns),
    )
