# `app.campaigns` — templates, campaigns, sequences, dispatcher

| Module | What |
|---|---|
| `render.py` | Jinja2 sandbox + spin syntax, context builder, `extract_placeholders`, `extract_variables`, `contains_link`, `validate_template` |
| `templates.py` | template/variant CRUD, per-variant stats, preview on real data |
| `audience.py` | filter → companies → one channel per company |
| `scheduler.py` | the planner (pure functions): capacity, window suggestion, spread + jitter, gaps, accounts, `respread` |
| `policy.py` | effective policy (settings + campaign overrides), warm-up caps, daily counters, last send per account |
| `preflight.py` | traffic light per recipient |
| `service.py` | campaign lifecycle, review grid, monitor, results, re-run |
| `effects.py` | side effects of WhatsApp events on campaigns/sequences (reply, opt-out, receipts, pausing) |
| `sequences.py` | sequences, enrollments, step timing, materialisation |
| `dispatcher.py` | the background loop (started by `__init__.py` via `plugins.on_startup`) |

## Rendering (`render.py`)

Spin is resolved first, in one left-to-right pass: `\{ \} \| \\` are literal; `{{ … }}`, `{% … %}`, `{# … #}` are
Jinja and copied byte-for-byte; `{a|b|c}` picks one option with `random.Random(seed)` (options may contain Jinja
tokens; no nested groups; `{abc}` without `|` and an unclosed `{` stay literal). `seed = f"{campaign.seed}:{recipient_id}"`
so a re-render is identical. Jinja then runs in an immutable `SandboxedEnvironment` (autoescape off) with a
`StrictUndefined` subclass: missing or empty variables are **reported** (`missing_variables`, text `None`), and are
simply false inside `{% if %}`. Context: `company` (name, display_name, city, type, audit_class, fit_score,
website), `contact` (full_name, first_name, role, honorific «الأستاذ/المهندس/الدكتور»), `research`
(`research["المشروع/الحالة"]`), `sender` (brand setting: company, sender_name, signature), `ai_hook`. Filters:
`first_name`, `honorific`, `display_name`. Use `company.display_name` in customer messages: it is the legal name
without «شركة شخص واحد», «مساهمة مقفلة/غير مدرجة», «ذات مسؤولية محدودة», text in parentheses and a descriptive
tail after a spaced dash («لتطوير» is corrected to «للتطوير»); `company.name` stays the legal name.

`render_text(body, context, seed) -> RenderResult(text, missing_variables, errors, has_link, length)`.
`extract_placeholders(body)` returns the raw Jinja tokens (what a proofreader must keep byte-for-byte).

## Planner (`scheduler.py`)

1. Sendable spans = window ∩ business days/hours (campaign `business_hours_json`, else the setting), one per day.
2. Capacity per account and day = min(cap left, `min_gap`-spaced slots that fit around slots already reserved on the
   account); the day total is limited by the campaign's `daily_cap`. Cap for a day = `wa_accounts.daily_cap` if set,
   else the warm-up tier for the days since `warmup_started_on` (`sending_policy.warmup`, e.g. 15 then 30), else
   `steady_cap`. Already-sent messages today and reserved `scheduled_sends` count.
3. Not enough → 409 `window_too_small` `{needed, capacity, suggested_window_end}` (binary search; minute precision
   for windows over an hour, second precision below).
4. Day quotas ∝ sendable seconds. Inside a day the first send is at the span start
   + `uniform(0, min_gap)` — a campaign starts sending when its window (or the business day) opens, not in the
   middle of it — and the others at `k·span/q ± jitter·span/q` (k = 1…q-1); accounts interleaved by remaining cap;
   per-account `min_gap` and reserved slots enforced (forward pass, backward pass, even subset of the tightest grid).
   «أرسل التالي الآن» (`/send-next-now`) pushes the next one out at once.

The plan is stored as `campaign_recipients.send_at` (+ `preflight_json.planned_account_id`); `scheduled_sends` are
created at launch.

## Pre-flight colours

green = verified mobile, not blocklisted, nothing in `dedupe_days`, variables filled, proofread clean, no link in a
first message (`no_links_first`). yellow = `unverified`, `proofread_changes`, `ai_hook_missing`, `ai_hook_dropped`,
`too_long`. `ai_hook_dropped`: the AI wrote a hook the grounding checks refused
(`uncited`, `unsupported_number:*`, a hard flag…); the text is rendered without it, the reason's `detail` has
`flags` and `job_id`, and `preflight_json.render.ai_hook = {job_id, flags, dropped, drop_flags}` keeps the hook
job of every AI render. The operator may approve the template-only text.

**What is proofread (October 2026, after a live test).** Per recipient, only the text written for that recipient:
the AI hook sentence at render (`preflight.proofread_written_part`: the corrected sentence is put back into the
whole message, `proofread.scope = "ai_hook"`) and the operator's inline edit (the whole new text). The template's
own wording was approved once and is proofread in the template editor; re-asking the model for every recipient
gave unstable suggestions on approved wording («يعطيكم» → «يعطيك») and cost one model call per recipient (a
variables-only campaign of 1,000 companies now renders without a model call). Every data value in the text
(`render.protected_values`: company / contact / sender names, research fields) reaches the proofreader as a
placeholder that must survive byte-for-byte — for campaign hooks, inline edits and sequence steps — so a company
called «إختبار» is never "corrected". `proofread_changes` carries `detail.changes` (first 5 `{from, to, reason}`),
shown in the review grid's traffic light («جدًا» بدل «مرة»).
red = `no_channel`/`not_mobile` (not a phone, or a 920 / landline number no check confirmed on WhatsApp)/`wa_not_exists`, `blocklisted`, `opted_out`, `duplicate_company`, `recent_contact`,
`missing_variables`, `render_error`, `empty_text`, `link_not_allowed`. Red cannot be approved (409 `preflight_red`).

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET/POST | `/api/templates` | filters `purpose`, `is_active`, `q`; body validated (422 `invalid_template` with the error list) |
| POST | `/api/templates/validate` | `{body}` → `{errors, placeholders, variables, has_link}` |
| GET/PATCH/DELETE | `/api/templates/{id}` | DELETE (any user, only when unused): 409 `template_in_use` when a campaign or sequence uses it or messages were sent with it |
| POST/PATCH/DELETE | `/api/templates/{id}/variants[/{vid}]` | `{label (auto A, B…), body, weight}` |
| POST | `/api/templates/{id}/preview` | `{company_id, contact_id?, seed?, ai_hook?, variant_id?, body?}` → `{text, missing_variables, has_link, length, errors}` |
| GET/POST | `/api/campaigns` | create: name, template_id, personalization_mode, approval_mode, window_start/end, business_hours_json, wa_account_ids, daily_cap, min_gap_seconds, jitter_pct, no_links_first, dedupe_days |
| GET/PATCH/DELETE | `/api/campaigns/{id}` | PATCH beyond `name` only in draft/review (409 `campaign_locked`). DELETE (any user) only in `draft`, `review`, `aborted`, `completed`: a running/paused/scheduled campaign gets 409 `campaign_active` (abort it first); sent messages stay in the inbox with `campaign_id` cleared |
| POST | `/api/campaigns/{id}/audience` | `{filter: {company_ids?, saved_view_id?, q, audit_class[], city[], lifecycle_stage[], tag[], owner_user_id, has_verified_mobile, targeting_decision, min_score, is_archived}}` → `{total, included, excluded, by_reason}` |
| POST | `/api/campaigns/{id}/plan` | optional overrides (same fields as create) → `{planned, capacity, first/last_send_at, buckets: {hours, days}, accounts}` |
| POST | `/api/campaigns/{id}/render` | variant by weight, AI hook (modes `variables+ai_hook`, `ai_full_draft` or `requires_ai_hook`), pre-flight; `review_flagged` auto-approves green |
| GET | `/api/campaigns/{id}/recipients` | `?status=&color=&page=`; each row has text, colour, reasons, `render` metadata |
| PATCH | `/api/campaigns/{id}/recipients/{rid}` | `{rendered_text?, status?: approved|excluded|pending}` (pre-flight re-runs after an edit) |
| POST | `/api/campaigns/{id}/approve-all-green` | |
| POST | `/api/campaigns/{id}/launch` | zero `pending`, ≥1 approved, a connected account (409 `pending_recipients` / `no_connected_account`); re-plans a stale plan |
| POST | `/api/campaigns/{id}/pause` · `/resume` · `/abort` · `/send-next-now` | resume re-spreads overdue slots from now; send-next-now ignores gap and hours, not the cap/kill switch, and is audited (`campaign.send_next_now`, actor + scheduled send) |
| GET | `/api/campaigns/{id}/monitor` | counts, `next_sends`, planned-vs-sent per hour, recent log, accounts (cap, sends today, failures) |
| GET | `/api/campaigns/{id}/results` | funnel (recipients, sent, delivered, read, replied, opted_out, failed, rates) overall and `by_variant` |
| POST | `/api/campaigns/{id}/rerun-excluded` | new draft with the excluded/failed companies (channels re-picked) |
| GET/POST | `/api/sequences` · GET/PATCH/DELETE `/api/sequences/{id}` | steps `[{delay_days, relative_to: send|read, template_id}]` |
| POST | `/api/sequences/{id}/enroll` | `{company_ids[]}` or `{campaign_id, recipient_status? (default sent/delivered/read)}` |
| GET | `/api/enrollments` | `?sequence_id=&state=` |
| POST | `/api/enrollments/{id}/stop` | `stopped_manual` |

WS: `campaign.progress {campaign_id, status, counts}`. Notifications: `campaign.launched`, `campaign.paused`
(with the reason), `campaign.completed`, `campaign.unknown_delivery` (rows closed after a crash), `sequence.paused`,
`followup.suggested`.

## Dispatcher

A tick every 20 s (`dispatcher.TICK_SECONDS`, first tick after `INITIAL_DELAY_SECONDS`): materialise due sequence
steps; reconcile `locked` rows older than 10 min (below); pick due rows (`status` `scheduled`, `send_at <= now`,
ordered by `send_at`), **one per account**, if the campaign is `running` (or the enrollment `active`), the account
`connected`, `kill_switch` off, inside business hours (rows more than 2 h late are re-spread forward first),
`min_gap_seconds` since the account's last outbound message **of any kind** (campaign, sequence, manual reply, typed on
the phone; only campaign/sequence messages count toward the daily caps), account and campaign daily caps not reached;
lock it; re-run the pre-flight (blocklist/opt-out → recipient `opted_out`, dedupe, not on WhatsApp → `skipped`; a held
recipient → the row back to `held`) and write a `queued` **placeholder message** (`raw_json.placeholder`) in the same
transaction; right before the gateway call (inside the account's send lock) re-check the recipient (a reply, opt-out,
hold, pause or the kill switch that arrived meanwhile stops the send: the placeholder is removed and the row
cancelled, held or released); send with `typing_ms ∈ [typing_min_s, typing_max_s]`; complete the placeholder +
activity `campaign_send`, recipient `sent` (`replied` with the yellow reason `sent_during_reply` when the reply
landed during the gateway call), conversation `awaiting_reply` with `awaiting_until = now + followup_after_send_days`,
template `sent_count`. Failures: attempts+1, retry after 2 then 10 min (the placeholder is removed), then `failed`
(the placeholder becomes the failed message kept for the inbox); `consecutive_failures_pause` failures in a row on an
account, or `GatewayUnavailable`, pause the campaign (notification). A 504 is never resent (`unknown_delivery`), and a
send whose recording fails is closed as `sent` (`last_error = record_failed…`) instead of being released for a second
send. An error before the gateway call is retried (a busy database costs no attempt). Running campaigns with no open
sends become `completed` (a `held` row is open). Every 10 minutes, conversations still `awaiting_reply` after
`awaiting_until` get one task «متابعة مقترحة» (marker: `awaiting_until` is cleared and an open follow-up task for the
same company/contact is not duplicated) and a notification. Each tick also notifies once per episode about accounts
`connecting` for 30 minutes.

**Crash safety.** A `locked` row is never re-sent blindly: at startup every `locked` row (nothing of
ours is sending yet), and during ticks every row locked for more than 10 minutes, is closed as `sent` with
`last_error = unknown_after_restart`; its placeholder (or a new row with the approved text) becomes a `queued` message
flagged `raw_json.unknown_delivery` that a later `message.status` for that JID settles, and the operator gets
«تحقق من آخر رسالة قبل التوقف». If the original send completes after all, its result settles the same message.

`scheduled_sends.status`: `scheduled` → `locked` → `sent` | `failed` | `cancelled`; `held` = paused by a suspected
opt-out (never picked, counts as open; see `app/wa/README.md`, opt-out). The enum's `pending` is accepted as
`scheduled` when read.

## Sequences

`enrollments.current_step` = index of the next step; `next_run_at` = when it is materialised (last outbound message,
or now, + `delay_days`; for `relative_to: read` the read time, `None` until a read receipt arrives). A campaign send to
an enrolled person who has not received a step yet re-bases step 1 on that send. The step text is rendered at send
time with seed `"{enrollment_id}:{step_id}"` (variables only; a render failure pauses the enrollment). A step goes
out on the account of the person's latest conversation when it is connected, else the default/any connected
account. Editing steps updates the rows in place by position (open sends and message history keep their step). Replies and
opt-outs stop enrollments (`stopped_reply`, `stop_reason` `reply`/`opt_out`); a suspected opt-out pauses them
(`stop_reason = suspected_opt_out`, waiting steps `held`); the last step → `completed`.

Enrolling is the approval of the sequence's templates (owner decision), but every materialised step still passes
the campaign rules before it goes out: the same weighted variant pick as campaigns (seeded), blocklist/opt-out,
the link rule (no link when nothing was sent to the person yet and `no_links_first`), dedupe (another *sequence*
wrote to the number/company within `dedupe_days`; the campaign a sequence follows up and its own earlier steps do not
count), and the proofreader when one is registered (suggestions = yellow: the step still goes out and
`raw_json.proofread` keeps them; a forbidden phrase or internal information = red). A red step is cancelled, the
enrollment `paused` with `stop_reason` `link_not_allowed` / `recent_contact` / `proofread_red`, and a
`sequence.paused` notification is sent. `{{ ai_hook }}` in a sequence template renders as an empty string (steps have
no AI hook).

## Schema gaps worked around (no migration added)

* `campaign_recipients` has no `rendered_from_json` and no account column: render metadata is
  `preflight_json.render` (`template_id, variant_id, variant_label, seed, missing_variables, edited…`) and the planned
  account is `preflight_json.planned_account_id`; the message row gets `rendered_from_json` at send time.
* `templates` has `sent_count/replied_count/reply_rate` columns instead of a `performance` JSON (exposed as
  `performance` in the API); per-variant stats are computed from recipients.
* `sequence_steps` has no `variant_id`: a step's variant is chosen by weight at send time (`variant_id` is accepted and
  ignored).
* `conversations` has no JSON column: the follow-up marker is "`awaiting_until` cleared" + the open task itself.

## Phase 4 additions

* `GET /api/templates?audience_class=A1,none` (`none` = templates without a class). `DELETE
  /api/templates/{id}?archive=1`: a template in use is archived instead of 409 (`is_active = false`, name suffixed
  «(مؤرشف)», 200 + the template); unused ones are deleted (204).
* Audience filter `not_contacted_days`: companies with an outbound message (not failed) or a logged call / e-mail /
  meeting in the last N days are left out of the audience altogether (unlike `dedupe_days`, which lists them as
  excluded `recent_contact` recipients).
* `GET /api/campaigns/{id}/recipients`: rows carry `reply_text` / `replied_at` (the first customer message after the
  send), the page carries `counts_by_color` over the whole campaign.
* `POST .../plan` stores its buckets in `stats_json.plan` (`buckets {hours, days}`, `accounts`); `/monitor` returns
  it as `plan`. `/monitor` and `/results` are typed (`MonitorOut`, `ResultsOut`) in the OpenAPI document.
* `POST /api/sequences/{id}/enroll`: `skipped[]` items are `{company_id, company_name, reason}`.
* `campaign.completed` is emitted to outbound webhooks when a running campaign completes.
