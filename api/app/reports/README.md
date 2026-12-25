# Reports (`/api/reports/*`)

Read-only aggregates for the «التقارير» screen (SPEC section 9 item 10, section 10 «Reports»). Any signed-in
user (admin or operator) may read them; nothing here writes to the database.

| File | What |
|---|---|
| `service.py` | every computation (SQL aggregates; see "Performance") and the `Period` / `Filters` types |
| `schemas.py` | Pydantic output models (they feed `openapi.json` and the web client) |
| `csvout.py` | `?format=csv`: one table per report, Arabic headers, UTF-8 with BOM, formula-safe cells |
| `router.py` | the endpoints; mounted by `app/routers/reports.py` (auto-discovered by `app.routers`) |

`app.reports` is not in `app.core.plugins.EXTENSION_PACKAGES`, so the router is exposed through the thin module
`app/routers/reports.py`. The package itself has no `router` attribute and no `routers` subpackage, so adding it
to the extension list later can never mount the endpoints twice.

## Common parameters

| Parameter | Meaning |
|---|---|
| `from`, `to` | Asia/Riyadh calendar days, both inclusive (`2026-09-01`). Default: the 30 days ending today. `from > to` → 422 `invalid_range`; more than 3660 days → 422 `range_too_long`. |
| `range` | every report: `7d`, `30d`, `90d` ending at `to` (ignored when `from` is given) |
| `account_id` | WhatsApp account: messages and conversations of that account |
| `campaign_id` | one campaign: its messages / recipients (inbound messages: conversations that received it) |
| `owner_user_id` | company owner (deals: deal owner); in the activity report: the operator |
| `format` | `json` (default) or `csv` (`text/csv; charset=utf-8`, BOM, `Content-Disposition: attachment`) |

Every response carries `period {from_date, to_date, days, timezone}` and the `filters` applied. Rates
(`*_rate`) are fractions 0..1 with 4 decimals (as in the campaign results); `conversion_pct` / `overall_pct`
are percentages with 1 decimal; money is SAR with 2 decimals; `null` means "no denominator" (nothing sent,
nothing measured), never 0.

Riyadh buckets (day, weekday 0 = Sunday, hour, month) are computed in SQL with `strftime(..., '+180 minutes')`:
Saudi Arabia keeps UTC+3 all year. Timestamps in the JSON are UTC ISO strings.

## Vocabulary used by several reports

* **sent**: an outbound message whose status is not `failed` (`queued` counts: it most likely left the phone).
* **attempt** (heatmap, templates' replies): an outbound message that is the conversation's first, the first
  after a customer message, or sent ≥ 12 h after the previous message. A quick burst of two messages is one
  attempt; a follow-up three days later is a new one.
* **answered**: the customer wrote after the message and before our next attempt, so a reply that only came
  after a later follow-up is credited to the follow-up (`timeline()` computes this with window functions).
* **interested** intents: `interested`, `wants_details`, `wants_price`, `wants_demo` (`conversations.ai_intent_latest`).
* **demo** stages: per pipeline, every stage whose sort order is ≥ the stage named like «ديمو» / «demo»
  («عرض/ديمو» in the default pipeline; fallback: the first open stage with probability ≥ 60), plus won stages.
  A lost deal counts as having reached demo when its `stage_change` activities show it got there.

## Endpoints

### `GET /api/reports/overview`
`companies_total` (active companies now), `contacted_companies` (≥ 1 sent message in the period),
`replied_companies` (contacted companies with an inbound message after that first contact), `reply_rate`,
`avg_first_reply_minutes` (conversations whose *first ever* outbound message falls in the period → their first
inbound message), `conversations_open` (new / awaiting_reply / replied / engaged, now), `deals_open`,
`deals_open_value_sar` (now), `deals_won {count, value_sar}` (won in the period), `campaigns_running` (now),
`messages_sent`, `messages_received`, `opt_outs` (contacts whose `opted_out_at` is in the period),
`ai_suggestions {accepted, edited, rejected, pending, acceptance_rate}` (decided in the period; pending: created
in it), `top_intents [{intent, label_ar, count}]` (top 5 latest intents of conversations with an inbound message
in the period).

### `GET /api/reports/funnel?group_by=audit_class|city|owner|campaign|variant`
Steps `targeted → sent → delivered → read → replied → interested → demo → quote → won`, plus `lost`. Each
step counts what reached **at least** that step (a won company also counts as replied, read, ...), so the
funnel is monotonic and `conversion_pct[step] = 100 × step / previous step`; `overall_pct = 100 × won / sent`.

* `audit_class`, `city`, `owner` — unit **company** (active companies). `targeted` = the companies of the group
  (with `campaign_id`: the campaign's non-excluded recipients); `sent` = a sent message in the period;
  `delivered` / `read` = best receipt of those messages; `replied` = an inbound message after the first one;
  `interested` = a conversation of the company has an interested intent; `demo` / `quote` / `won` = the
  company's deals (current state); `lost` = sent companies with a lost deal and no won deal.
* `campaign`, `variant` — unit **recipient** (`campaign_recipients`, excluded ones left out) whose send time
  (else planned time, else creation time) falls in the period. Receipts come from the message and the
  recipient status; `replied` = recipient status `replied` or `opted_out` after a send (same rule as the campaign results);
  intent from the conversation of the sent message; deals via the recipient's company. Variant key:
  `recipient.variant_id`, else `messages.template_variant_id`; label «القالب · A».

Rows: `{key, label, targeted, sent, delivered, read, replied, interested, demo, quote, won, lost,
conversion_pct, overall_pct}` and a `total` row. `null` keys get labels «غير مصنف», «غير محدد», «بلا مسؤول».

### `GET /api/reports/reply-heatmap?min_n=5`
`sent[7][24]` = attempts sent per Riyadh weekday (0 = Sunday) × hour, `replies[7][24]` = those answered,
`reply_rate[7][24]` (`null` where nothing was sent), `best_hours` = top 5 slots by rate with at least `min_n`
attempts (ties: more sends first) as `{weekday, weekday_ar, hour, rate, n, replies}`, and the totals. The rate
answers "when should we send", because replies are counted at the hour of the message they answer.

### `GET /api/reports/campaigns`
Campaigns launched in the period (never launched: created in it), plus every scheduled / running / paused one
(`campaign_id` returns just that one). The figures cover each campaign's whole life: `counts` by recipient
status, `recipients` (not excluded), `sent`, `delivered`, `read`, `replied`, `opted_out`, `failed`,
`reply_rate`, `opt_out_rate` (per sent), `variants [{variant_id, label, sent, replied, opted_out, reply_rate}]`,
`best_variant` (highest reply rate among variants with ≥ 5 sends, else `null`), `avg_first_reply_minutes`
(each sent recipient: send → first inbound message after it).

### `GET /api/reports/templates`
Every template with its variants (plus «النص الأساسي» for sends without a variant, or when the template has no
variants): `sent`, `replied` (answered), `reply_rate`, `opted_out` (answered and the conversation is
`opted_out`) for messages sent in the period, and `last_used_at` (all time).

### `GET /api/reports/activity?group_by=user|shift|day`
Per operator, per shift (shifts overlapping the period; figures inside the shift's own window, by its user) or
per Riyadh day: `messages_sent` (manual: sent by a user, not campaign/sequence), `replies_handled` (manual
messages that answer a customer message: the previous message is inbound — what moves a conversation to
`engaged`), `tasks_completed` (`task_done` activities), `calls_logged` (`call` activities), `activities_total`
(every activity with that actor), `suggestions_accepted|edited|rejected` (`decided_by`, `decided_at`),
`shift_hours` (shift time inside the period / the day; a shift still open runs to now). `owner_user_id`
narrows to one operator; `account_id` applies to messages. Plus a `total` row.

### `GET /api/reports/pipeline?pipeline_id=`
`stages` of the pipeline (default pipeline when omitted): open stages = open deals now (count, value, weighted
= value × deal probability), the won stage = deals won in the period, the lost stage = deals lost in the period.
`open`, `open_weighted_sar` (every pipeline), `won`, `lost`, `win_rate` (period), `by_month` (the six Riyadh
months ending with the period's last month: won/lost count and value), `lost_reasons` (top 10 of the period,
blank → «غير محدد»), `avg_days_to_win` (created → won), and `forecast` = `services.deals.forecast(months=3)`
(same filters: owner, pipeline when given).

### `GET /api/reports/response-times`
Two distributions `{count, unanswered, avg_minutes, median_minutes, buckets}` with buckets `lt_1h`, `1_4h`,
`4_24h`, `1_3d`, `gt_3d` (lower bound inclusive):

* `first_reply` — conversations whose first ever outbound message is in the period → the customer's first reply;
* `operator_reply` — customer turns in the period (an inbound message after one of ours, or the first message;
  after a week of silence a customer message also opens a new turn) → the next manual message of an operator.

## CSV

`?format=csv` on every endpoint. Tables: overview (المؤشر, المفتاح, القيمة), funnel (one row per group + الإجمالي,
counts then conversion %), heatmap (168 rows: اليوم, رقم اليوم, الساعة, أُرسل, ردود, معدل الرد), campaigns,
templates (a «الكل» row per template, then its variants), activity (+ الإجمالي), pipeline and response-times in
long format (first column = section). File name `report_<name>_<from>_<to>.csv`.

## Performance

No query runs per row. Each report issues a fixed number of statements (asserted by
`test_query_count_does_not_grow_with_rows`): grouped subqueries joined once, one windowed pass over the
messages for attempts/replies (`timeline()`, reading from a week before the period), one-pass distributions
(median via `row_number`). Measured on this PC with 20k companies and 100k messages in one month: funnel
≈ 0.25 s, overview ≈ 0.8 s, heatmap / templates / response-times ≈ 1.3–1.4 s, the others < 0.15 s.

## Tests

`tests/test_reports.py` (28 tests) seeds a hand-checked September 2026 dataset (8 active companies + 1
archived, a running campaign with two variants, replies at known Riyadh hours, deals in several stages including
a lost deal that reached «عرض/ديمو», quotes, activities, shifts, AI decisions) and asserts exact numbers for every
endpoint, filters, the empty period, CSV shape, authentication and the constant query count.
