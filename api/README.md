# AI Sales CRM — API (`api\`)

FastAPI + SQLAlchemy 2 + Alembic on SQLite (WAL, FTS5). Python 3.12 managed by `uv` (interpreter in
`tools\python`, venv in `api\.venv`). Always dot-source the environment first:

```powershell
. .\scripts\env.ps1
cd api
uv sync --extra voice                     # create/refresh .venv (+ faster-whisper and the CUDA 12 wheels)
uv run python -m app                      # serve on 127.0.0.1:8820 (0.0.0.0 when the lan_enabled setting is true)
uv run pytest -q                          # tests (temporary data dir per test)
uv run ruff check .                       # lint
uv run python -m app.cli create-admin --name "..." --email a@b.example --password "..."
uv run python -m app.cli export-openapi   # writes api\openapi.json (also written at every startup)
uv run python -m app.cli migrate          # alembic upgrade head (the API also does this at startup)
uv run python -m app.cli reset-login-throttle
uv run python -m app.cli reindex          # rebuild the FTS tables
```

`uvicorn app.main:app` also works (the app object is created lazily on first access).

## Layout

| Path | What |
|---|---|
| `app/main.py` | app factory `create_app(settings)`, lifespan (migrations, seeding, plugin hooks, `openapi.json`), SPA fallback |
| `app/core/` | `config` (settings + `data\secrets.json`), `security` (argon2, session cookies, login throttle), `deps` (DB, `CurrentUser`, `AdminCtx`, `RequestCtx`, paging), `errors` (`AppError`), `logging`, `ws` (hub), `plugins`, `health`, `ids` (ULID), `time`, `normalize` |
| `app/db/` | `base` (declarative base, `UTCDateTime`, mixins), `session` (engine, `get_db`, `write_lock`, `write_session`, `run_migrations`), `fts` (FTS5 maintenance and search) |
| `app/models/` | every table of SPEC section 4, one module per domain; `enums.py` holds the string enums |
| `app/schemas/` | Pydantic I/O |
| `app/services/` | business rules (routers stay thin) |
| `app/routers/` | one module per resource, auto-discovered |
| `app/core/principal.py` | API tokens on `/api/*` (`Authorization: Bearer`), see «Phase 4» below |
| `app/integrations/` | API token CRUD, outbound webhooks (+ delivery worker), website lead intake |
| `app/voice/` | Whisper on the GPU: transcribe, call memos, inbound WhatsApp voice notes |
| `app/email/` | SMTP settings, AI e-mail drafts, sending, `mailto:` |
| `alembic/versions/` | `0001_initial` creates all tables + FTS tables; `0002_integrations` adds the integration tables and columns; `0003_refinements` adds `outbound_webhooks.is_local/allow_private` and renames the last-contact research keys (single head) |

## Conventions

* IDs are 26-char ULID strings (`app.core.ids.new_id`). Timestamps are aware UTC datetimes (`UTCDateTime`).
* Every table has `id`, `created_at`, `updated_at`; business tables also `created_by` / `updated_by`.
* Errors: `raise AppError(code, message_ar, status=400, detail=None)` → `{"error": {"code", "message_ar",
  "detail"}}`. Validation → 422 `validation`; 401 `auth_required`; 403 `forbidden`; 404 `not_found`;
  409 domain codes (`conflict`, `duplicate_channel`, `shift_open`, ...).
* Lists: `?page=1&page_size=50&sort=-updated_at` → `{items, total, page, page_size}`; multi-value filters accept
  `?x=a&x=b` or `?x=a,b`.
* Writes: routers take `ctx: RequestCtx` (or `AdminCtx`), services set `created_by/updated_by` and call
  `app.services.audit.record_ctx(...)` / `record_change(...)` (changed fields only), routers `db.commit()`.
* SQLite writes: HTTP write requests (POST/PUT/PATCH/DELETE) hold `app.db.session.write_lock` for the request.
  Background jobs use `with write_session() as s:` (commits on success). **Never call `write_session()` inside
  a request** (the lock is not re-entrant): use the request's session. A write route that must do slow work first
  (the import commit's pre-import backup) is `async`, authenticates with `UnlockedCtx` (`app.core.deps`, resolved
  with a read-only session, no request-wide lock) and then writes in a short `write_session()` of its own.
* Roles: `tests/test_security.py::test_role_matrix_operator` lists every mutating route of the
  OpenAPI document with its decision (admin-only = 403 for an operator) and fails when a new route has none: add
  the route to `ADMIN_ONLY` or `OPERATOR` there.
* `/docs`, `/redoc` and `/openapi.json` need a signed-in session when LAN access is enabled (setting `lan_enabled`
  or `SALESAI_LAN_ENABLED`); requests from loopback are always allowed. `/health` stays open and carries no phone
  numbers.
* Login throttle: 10 failures per IP per 15 minutes and 20 per account (e-mail) per hour → 429; counters persist in
  `data\login-throttle.json` (`python -m app.cli reset-login-throttle` clears them).
* FTS: after creating or changing a company/contact/message call `fts.reindex_company(session, c)`,
  `fts.reindex_contact(session, contact)` or `fts.index_message(session, m)` in the same transaction.
  Index text and queries go through the same search normaliser (`normalize_search`: the `normalize_arabic`
  rules plus ة → ه, so «العامة» and «العامه» match each other). `research_json` contributes its **values only**
  (`fts.research_search_text`): never its keys (the workbook's column headers, the same for every imported
  company), never keys starting with `_`, and each value loses its URLs, e-mail addresses and dates; numeric-only
  values and yes/no / «غير مثبت» flags are skipped and a value is capped at `fts.RESEARCH_VALUE_MAX_CHARS` (500)
  characters. The company's website domain, e-mail and phones are indexed from their own columns. After changing
  any of these rules run `uv run python -m app.cli reindex` (stop the CRM first: the running API holds the old
  rules for its queries until it restarts, and its write lock is per process).

## Extension points for later work packages

### Plugin registry (`app.core.plugins`)
`app.wa`, `app.campaigns` and `app.ai` are imported automatically at app creation **if the package exists**
(a package that fails to import is logged and reported in `/health` as an `error` component; the CRM keeps
running). Inside the package (its `__init__.py` should import the submodules that register things):

```python
from app.core import plugins


@plugins.on_startup  # sync or async; takes no argument or the FastAPI app
async def start_dispatcher(app): ...


@plugins.on_shutdown
def stop_dispatcher(): ...


plugins.register_router(router)  # mounted under /api
plugins.register_router(events_router, internal=True)  # mounted at the root, e.g. /internal/wa/events
```

Routers are also discovered without registration: a module-level `router = APIRouter(...)` in the package
itself or in any module of its `routers` subpackage (`app/wa/routers/*.py`) is mounted under `/api`, or at the
root when that module sets `INTERNAL = True`. The same rule applies to `app/routers/*.py`.

### Health registry (`app.core.health`)
```python
from app.core import health


async def ollama() -> dict:  # or a plain status string, or a sync function
    return {"status": "ok", "model": "crm-assistant", "gpu": True}


health.register("ollama", ollama)
```
`/health` and `/api/health` (no auth) return `{status, version, time, db, components}`. Each check runs under
`asyncio.wait_for(…, 1.5 s)`; timeouts show `{"status": "unreachable"}`, exceptions `{"status": "error"}`.
Results are cached ~5 s and refreshed in the background; the endpoint answers in < 0.5 s regardless.

### Notifications (`app.services.notifications.notify`)
```python
notify(session, user_id_or_None, kind, title, body=None, link=None)  # None = every active user
session.commit()  # WS event {"type": "notification", "payload": {...}} is pushed after the commit
```

### WebSocket hub (`app.core.ws.hub`)
`GET /api/ws` (session cookie required; close code 4401 otherwise, 4403 for a foreign Origin). Messages are
`{"type", "payload", "at"}`; the first is `hello`, then `ping` every 30 s (a client may send the text `ping`
and gets `pong`). Server side:

* async: `await hub.broadcast(type, payload)`, `await hub.send_to_user(user_id, type, payload)`
* sync/any thread: `hub.publish(type, payload, user_id=None)`
* transactional: `hub.publish_after_commit(session, type, payload, user_id=None)` (dropped on rollback)

Events emitted by this package: `company.created|updated|deleted`, `contact.created|updated|deleted|opted_out`,
`shift.started|ended`, `settings.updated`, `notification`.

### Settings registry (`app.services.settings`)
`register_setting(key, default, validator)` where `validator` is a Pydantic model (object values are merged
over the current value) or a callable raising `ValueError`. Missing keys are seeded at the next startup.
`get_setting(session, key)` reads one value.

### Normalisation (`app.core.normalize`)
`normalize_arabic`, `normalize_company_name`, `normalize_digits`, `normalize_saudi_phone(raw) -> "+966…" |
None`, `normalize_phone` (Saudi first, else explicit international), `classify_phone(e164) -> mobile |
unified920 | landline | tollfree | other`, `split_multi_phone`, `is_valid_email`, `normalize_url`,
`normalize_url_domain`, `parse_excel_datetime`, `normalize_header`, and the FTS helpers `normalize_search`,
`fts_text` / `fts_query` (search only: they fold ة → ه; `normalize_arabic` / `normalize_company_name` keep ة
because stored `name_normalized`, dedupeand imports depend on them). Contact channels use `app.services.contacts.parse_channel(value_raw, kind)` (tollfree is stored
as `landline`; Saudi 920/landline numbers are never stored as `mobile`).


## Voice, e-mail, tokens, webhooks, website leads

Migration `0002_integrations` (single head, applied at startup and by `scripts\update.ps1`): tables `api_tokens`,
`outbound_webhooks`, `webhook_deliveries`; columns `memory_documents.meta_json` (the `<!-- crm-meta -->`
first line moved there; the old form is still read), `quotes.meta_json` (notes / validity / issue date, moved
out of `totals_json`; old rows still read), `contacts.source` (`manual`, `import`, `website`, `whatsapp`,
`ai_suggestion`, `voice_memo`; backfilled `import` from imported channels), `audit_log.actor_label`.
The downgrade restores the old forms (columns are dropped with `ALTER TABLE ... DROP COLUMN`, never a table
rebuild).

### API tokens and bearer auth (`app.core.principal`, `/api/tokens`)

* Admin CRUD: `GET/POST /api/tokens`, `PATCH/DELETE /api/tokens/{id}`. `POST` returns the plain token
  (`est_...`) **once** (`token`); only its SHA-256 is stored (`prefix` = first 10 characters, to recognise it).
  Body `{name, scopes: ["intake"] (default) | ["read"] | ["intake", "read"] | ["write"], expires_at?,
  confirm_write?}`; `write` (stored as `["read", "write"]`) needs `confirm_write: true` (422
  `confirm_write_required`), on create and when `PATCH` grants it; `PATCH` can rename, change scopes, expiry,
  `is_active` (revoke).
* `Authorization: Bearer <token>` on any `/api/*` route: a pure ASGI middleware resolves it (read-only
  session) and every user dependency (`CurrentUser`, `RequestCtx`, `AdminCtx`, `UnlockedCtx`, `WaUser`,
  `WaCtx`, `AiUser`) returns a `TokenPrincipal` (`id = None`, `role = "operator"`). Rules
  (`principal.token_refusal`): invalid / revoked / expired -> 401 `invalid_token`; scope `intake` -> only
  `POST /api/intake/lead` and `GET /api/health` (403 `token_scope`); scope `read` -> GET/HEAD/OPTIONS only (403
  `token_read_only`); a token is never an admin (admin routes -> 403 like an operator). Whatever the scope, 403
  `token_forbidden` for the people-only areas (`/api/auth`, `/api/shifts`, `/api/notifications`, `/api/tokens`,
  `/api/webhooks`, `/api/email/settings`, the WebSocket) and for `TOKEN_DENIED_ROUTES` : `/api/wa/accounts/*/(qr|connect|pair|logout|disconnect)`, sending `POST /api/conversations/*/messages`,
  `/api/exports/*`, `/api/memory/(bundle|ask)`, `/api/backups*`, settings writes, every AI generation route
  (`POST /api/ai/*` except `/api/ai/suggestions/*`, `GET /api/ai/digest`), `/api/email/(draft|send)`,
  `/api/voice/(transcribe|memo)`, `/api/campaigns/*/(launch|resume|send-next-now)` and
  `/api/companies/*/intake/(merge|dismiss)`. `tests/test_token_scopes.py` walks every route of the OpenAPI
  document per scope. Writes record `created_by = null` and the audit row `actor_label = "token:<name>"`
  (`GET /api/audit` shows it as `actor_label` and as `actor_name`). `last_used_at` is written at most once a
  minute. Cookie sessions are unchanged.

### Outbound webhooks (`app.integrations`, `/api/webhooks`)

* Admin CRUD `GET/POST /api/webhooks`, `GET/PATCH/DELETE /api/webhooks/{id}` (`{url, events[], is_active,
  secret?}`; the secret is returned on create and after `{"rotate_secret": true}`), `GET /api/webhooks/events`,
  `GET /api/webhooks/{id}/deliveries`, `POST /api/webhooks/{id}/test` (a signed `webhook.test` sent now).
* Events: `inbox.reply`, `inbox.opt_out` (keyword or operator confirmation), `deal.won`, `deal.lost`,
  `campaign.completed`, `contact.created` (`*` = all). Other packages call
  `app.integrations.events.emit(session, event, payload)`: one `webhook_deliveries` row per subscribed active
  webhook, in the caller's transaction (a rollback queues nothing); `emit` never raises.
* Delivery: `POST <url>` with `{id, event, occurred_at, data}` and headers `X-SalesAI-Event`,
  `X-SalesAI-Delivery`, `X-SalesAI-Timestamp` (unix seconds), `X-SalesAI-Signature: sha256=<hex>` =
  HMAC-SHA256(secret, `<timestamp>.<raw body>`). 2xx = delivered; otherwise retried after 2, 5, 15 and 60
  minutes, then `failed` (5 attempts). The worker runs in the API (a 5 s poll, woken right after a commit that
  queued something); `webhooks.AUTO_DELIVER` keeps it idle under pytest. A failed «اختبار» counts in `failures`
  like a real delivery.
* URL policy (`webhooks.check_url`): credentials in the URL -> 422 `url_credentials`; link-local /
  cloud-metadata addresses (`169.254.0.0/16`, `fd00::/8`, `fe80::/10`) -> 422 `url_not_allowed` unless
  `allow_private: true`; unspecified / multicast -> 422 `invalid_url`. Loopback, private ranges, `localhost`,
  `*.local` and single-label names (a local n8n) are accepted and stored `is_local: true` (the settings page shows
  a warning). Before each real delivery the host name is resolved again; a name that now points at a link-local /
  metadata address is not called (`blocked_address: …`, retried like any failure). `WebhookOut` carries
  `is_local` and `allow_private`.

### Website lead intake (`POST /api/intake/lead`)

For an `intake` (or `write`) token; a signed-in user may call it too. `{company_name, contact_name?, phone?,
email?, city?, source?, note?}`. Rules:

* 20 calls a minute and 200 a day per caller (token or user; every call counts) -> 429 `rate_limited` with
  `Retry-After`; an identical submission (normalised fields) within 10 minutes -> **200** `duplicate: true` with
  the first answer's ids (found through the `lead_intake` activity's `payload_json.fingerprint`).
* Match by phone (E.164), then e-mail, then normalised company name. **A match is never changed**: no channel,
  no contact, no tag, no un-archiving. The matched company gets a note and a task «طلب من الموقع» with the
  submitted data, an activity `lead_intake`, and `research_json["_intake_pending"]` (a list of `{id, at,
  company_name, contact_name, phone, email, city, source, note, matched_by, matched_contact_id,
  matched_contact_name, task_id, note_id}`, newest last, at most 20) for the «طلب من الموقع» card:
  `POST /api/companies/{id}/intake/merge {entry_id?, contact_id?, full_name?}` adds the submitted phone / e-mail to
  a contact of the company or to a new contact (channels that already exist are skipped and listed), tags the
  company «موقع» and removes the entry; `POST /api/companies/{id}/intake/dismiss {entry_id?}` removes one entry (or
  all). Both are for people (admin or operator), 404 `no_intake_pending` when nothing waits.
* No match: a new company (`lead`, source «الموقع»), a contact (`source = website`) with the channels, tag «موقع»,
  task «متابعة طلب من الموقع», activity, a note with the message, webhook `contact.created`.
* The task is due at the next business hour (now + 1 hour, moved into the `business_hours` setting's next window),
  reminder 15 minutes before; notification `intake.lead` to the active admins only.
* Answer: `{company_id, company_name, contact_id, created_company, created_contact, matched_by, pending_review,
  duplicate, added_channels (always []), task_id, activity_id, note_id, tag_id}`.

### Voice (`app.voice`, GPU-only faster-whisper)

* Install: `uv sync --extra voice` (pins as the crm-assistant: `faster-whisper>=1.2.1`, `nvidia-cublas-cu12`,
  `nvidia-cudnn-cu12>=9,<10`, `av<19`). Model `large-v3-turbo` from `models\whisper` (HF cache layout,
  `local_files_only`), `device="cuda"`, `float16`, loaded on first use and kept; the CUDA wheels' `bin`
  folders are added to the DLL search path and `PATH` . No CUDA -> 503
  `voice_unavailable` «نموذج الصوت يعمل على كرت الشاشة فقط…», never the CPU (the CPU Silero VAD is not used).
  Arabic by default, Arabic/English detected. `/health` component `whisper` and `GET /api/voice/status`.
* `POST /api/voice/transcribe` (multipart `file`: ogg/opus, m4a, mp3, wav, webm, at most 25 MB; `language`
  ar|en|auto) -> `{text, language, duration_s, segments[]}`; nothing stored. 415 `unsupported_audio`,
  413 `too_large`.
* `POST /api/voice/memo` (multipart `file`, `company_id`, `contact_id?`, `deal_id?`) -> transcript +
  `call_note_structure` -> a pending suggestion of kind **`call_note`** (payload `transcript`, `summary`,
  `interaction{outcome, next_action, contacts[]}`, `attachment_id`, `deal_id`); the audio becomes an attachment
  of the deal (when given) or the company. Accepting it (`POST /api/ai/suggestions/{id}/accept`, `apply`:
  `activity`, `tasks`, `new_contact`, `next_followup_days` = days until the next-action task) logs a `call`
  activity (lead -> contacted), a follow-up task for the next action and the named contacts.
* Inbound WhatsApp voice notes (media kind `audio`): an inbound hook schedules a background transcription
  (file confined to the gateway media folder / attachments), stores `messages.raw_json.transcript`
  (`transcript_language`, `transcript_at` or `transcript_error`), re-indexes FTS (body + transcript), publishes
  `inbox.message` with `updated: true`, then triggers the AI triage, which reads the transcript as the message
  text («[رسالة صوتية، نصها:] …»). `voice.runtime.AUTO_HOOKS` keeps it quiet in other packages' tests.

### E-mail (`app.email`)

* SMTP settings in `data\secrets.json` under `smtp` (`host, port, username, password, from_name, from_email,
  use_tls`): `GET/PUT/DELETE /api/email/settings` (admin; GET masks the password as `********`, PUT keeps the
  stored password when `password` is null or `********`), `POST /api/email/test` (to the admin's address).
  `use_tls`: port 465 = implicit TLS, other ports = STARTTLS.
* `POST /api/email/draft {company_id, contact_id?, purpose: opening|followup|quote|custom, instructions?}` ->
  AI job **`email_draft`** (`subject, body_text, body_markdown` (HTML stripped), `cited_fact`; same guardrails
  as the WhatsApp drafts plus the claim check) -> one suggestion of kind **`email`**.
* `POST /api/email/send {contact_id | to_email, company_id?, subject, body_text, attachment_ids[],
  suggestion_id?}` -> `aiosmtplib`; 503 `email_not_configured`, 502 `email_failed`, 422 `no_email`. Logs an
  `email` activity (payload: to, subject, body, attachments, message_id), moves a `lead` company to
  `contacted`, decides the `email` suggestion (`accepted`/`edited`).
* `GET /api/email/mailto?contact_id=|to=&subject=&body=` -> `{url, to}` (fallback without SMTP).

### AI grounding (prompts `_system` v3, `reply_triage` v3, `proofread` v3, `email_draft` v1)

* **Unsupported claims** (`validation.ClaimChecker`, setting `ai.claim_words`, default «معتمد، معتمدة، مرخص،
  الهيئة، ضمان، مجاني، مجانًا، خصم، شهادة، ISO، متوافق مع، مسجل لدى»): a reply / opening draft / objection answer /
  e-mail sentence with a claim word must be supported by a sentence of what the model read (knowledge, company,
  contact, earlier campaign messages; never the style rules, the thread, or negated memory sentences such as
  «لا تذكر أي خصم» or «شهادات ISO: غير منشور»). A claim with its key noun («معتمدة من الهيئة») needs both in the
  same sentence. Flag `unsupported_claim` (+ `claims[]` on the item) -> one retry with a correction, then the
  item is not offered as a suggestion (the job output keeps it).
* **Entity grounding** in `reply_triage`: `entities.names/phones/emails` and `new_contact.name/phone/email`
  that the thread (or the customer's CRM name) does not contain are dropped; a summary that introduces a name
  is flagged; flag `ungrounded_entity`, details in `output.ungrounded`.
* **Proofread** `changes`: when the model lists fewer changes than the word diff shows, the list is rebuilt
  from the diff (`changes_source: computed`, the model's reason kept where it matches).
* Suggestion payloads of `reply_triage` carry `interest_score`.

### Other endpoints and fields

`GET /api/messages/{id}/media` (inline for image/audio/video; confined to the gateway media folder and the
attachments); `MessageOut.media_url`, `.transcript`, `.transcript_error`; `range=7d|30d|90d` on every
`/api/reports/*`; `MemoryOut.company_name`; `GET /api/templates?audience_class=` (`none` = no class);
`DELETE /api/templates/{id}?archive=1` (200 + the archived template when in use); recipients `reply_text`,
`replied_at` and page `counts_by_color`; audience filter `not_contacted_days`; `campaigns.stats_json.plan`
(with `buckets`, `accounts`) returned as `plan` by `/monitor`; typed `MonitorOut` / `ResultsOut`; enroll
`skipped[]` with `company_name`; `DELETE /api/conversations/{id}` (admin; `closed`/`opted_out`, or `?force=1`);
`GET /api/companies/facets`; `GET /api/exports/companies.xlsx|csv?ids=`; `GET /api/audit?from=&to=`;
`GET /api/deals/board?status=open|won|lost`; `GET /api/tasks/calendar?company_id=`; `GET /api/users?all=1`
(`{id, name}` of active users, any role); `GET /api/today/badges` (`{today, overdue, inbox_unread,
needs_attention}`, cached 15 s, `?refresh=1`); phone numbers in notification titles/bodies are wrapped in
U+2066…U+2069 (`notifications.isolate_phones`).

**Campaign audience picker (October 2026).** `POST /api/companies/brief` takes the `GET /api/companies`
filters in a body plus `ids` (`[]` = none) and `is_archived: null` (both) and answers `{items, total}`: every
match (up to 20000) as `{id, name, city, audit_class, fit_score, lifecycle_stage, is_archived,
last_contact_at}` in `sort` order (default `-fit_score`). The wizard uses it for «تحديد كل النتائج» and to
restore a saved selection, the companies grid for its verified-mobile column. One filter definition
(`services.companies.filter_companies`) serves the grid, the exports, the brief rows and campaign audiences;
an audience of ticked `company_ids` plus filters keeps the picked order. API tokens: `write` scope (read tokens
stay GET-only).

## Cross-cutting rules

* **AI offer policy** (`app/ai/policy.py`): hard flags (`forbidden:*`, `placeholders_lost`,
  `internal_leak`, `unsupported_claim`, `link` in a first message) are never stored as suggestions (every job's
  output lists them under `rejected_by_policy`); soft flags (`too_long`, `uncited`, `no_identity`,
  `no_opt_out_hint`, `not_arabic`, `question`, `dialect:*`, `unsupported_number:*`) are stored with
  `needs_edit: true`, and accepting such a `reply` / `opening` / `variant` / `email` suggestion without an edited
  `final_text` (or sending the unchanged e-mail draft) answers 409 `edit_required` (`not_offerable` for an older
  hard-flagged row). Proofreading is not gated (its text is the author's own). Details in `app/ai/README.md`.
* **Campaign hooks**: see `app/ai/README.md` (hooks) and `app/campaigns/README.md` (`ai_hook_dropped`).
* **Opt-out**: conjugated / negated forms, see `app/wa/README.md`. New default phrases are merged once into
  an installed `opt_out_phrases` setting at startup (`settings.upgrade_defaults`, marker row
  `_defaults_upgrades`; keys starting with «_» are not listed by `GET /api/settings`).
* **Last contact**: `research_json._last_contact_at` / `_last_contact_kind` (migration 0003 renamed the old
  keys; the old ones are still read), exposed as `CompanyOut.last_contact_at` / `last_contact_kind`. Keys starting
  with «_» are operational state: the web research table and the research export columns skip them.
* **E-mail headers**: CR/LF in the subject, the recipient, the SMTP names/addresses become spaces in the
  validators and in `email.service.build_message` (`header_value`); whatever the e-mail library still refuses
  answers 422 `invalid_header` instead of 500.
* **Test isolation**: `Settings.testing` (env `SALESAI_TESTING`, set by `tests/conftest.py` together with
  `SALESAI_GATEWAY_URL = app.core.netguard.OFFLINE_URL`). Enforced centrally by `app.core.netguard`: every HTTP
  client of the API (gateway client, Ollama client, webhook deliveries) builds its transport with
  `netguard.transport_for(url)`, which under the test flag refuses at once any loopback request to the live ports
  (8820, 8821, 11434) and to the offline URL. The startup outbox flush and the "new secrets while a gateway runs"
  warning are no-ops under the flag. Test servers on other ports (the fake Ollama, the fake-mode gateway of
  `tests/fixtures/gateway.running_stack`) are unaffected.
* **Token scopes**: `app/core/token_routes.py` is the one declarative route → decision table (`NEVER`,
  `INTAKE`, `READ`, `WRITE`), complete over the OpenAPI document; unknown paths are refused (fail closed);
  `tests/test_token_scopes.py` fails when a route has no row.
* **Rate limits**: `app/core/ratelimit.RateLimiter` (sliding windows per key, 429 `rate_limited` with
  `Retry-After`); the intake uses `[(20, 60), (200, 86400)]` per token / user.
* **Acceptance**: `tests/acceptance/run.py` (run by `scripts\verify.ps1`) walks the whole stack on a temporary copy
  of the database with the fake-mode gateway; see `docs\QA.md`.
* **Planner**: the first send at the window (or business-day) start + `uniform(0, min_gap)`; see
  `app/campaigns/README.md`.
