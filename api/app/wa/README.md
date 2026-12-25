# `app.wa` — WhatsApp integration

Gateway client, webhook receiver, unified inbox, number verification, blocklist and the hook registry the AI
package plugs into. Campaign/sequence logic lives in `app.campaigns` (see its README).

| Module | What |
|---|---|
| `gateway.py` | `GatewayClient` (one method per gateway route), typed errors, per-loop client, per-account send lock, health component `gateway`, startup `POST /outbox/flush` |
| `routers/events.py` | `POST /internal/wa/events` (root, `INTERNAL = True`): HMAC check, timestamp window, dedupe |
| `events.py` | one handler per event type, each inside one write transaction |
| `service.py` | JIDs, channel matching, conversations, activities, opt-out detection/apply, message serialisation |
| `status.py` | monotonic receipts, mirror to campaigns, unknown-delivery settlement, pending receipts |
| `sending.py` | storing outbound messages (shared with the dispatcher) and manual operator messages |
| `accounts.py`, `verify.py`, `conversations.py` | services behind the routers |
| `hooks.py` | **hook registry for `app.ai`** (inbound triage, hook sentence writer, proofreader) |
| `state.py` | in-memory: consecutive failures per account, early receipts, last 20 000 event ids (persisted to `data\wa_seen_events.json`), `connecting` since when |
| `db.py` | `async_write_session()`, `run_write()`, `run_read()`; lock-free auth deps `WaUser`/`WaCtx`/`WaAdminCtx` |

## Gateway client

```python
from app.wa.gateway import (
    get_client,
    GatewayError,
    GatewayUnavailable,
    GatewayNotConnected,
    GatewaySendTimeout,
)

client = get_client()  # one httpx.AsyncClient per event loop, X-Gateway-Token from data\secrets.json
async with client.send_lock(account_id):  # never two sends at once on one account
    await client.send(account_id, jid, text="...", typing_ms=4200)
```

* Timeouts: 90 s, 210 s for media sends. Every error is an `AppError` subclass, so routes can let it propagate:
  `GatewayUnavailable` → 503 `gateway_unavailable` «بوابة واتساب غير متاحة» (connection refused/timeout),
  `GatewayNotConnected` → 409 `wa_not_connected`, `GatewaySendTimeout` → 504 `send_timeout`, others `GatewayError`
  with our code (`wa_account_not_found`, `wa_account_busy`, `wa_error`, `media_*`, …) and `gateway_code`/`gateway_status`.
* `send_timeout` (gateway 504, or our read timeout while sending) **is never retried**: the message is stored with
  `status=queued`, `wa_message_id=null`, `raw_json.unknown_delivery=true`; the next `message.status` for that JID with an
  unknown id settles it (`status.adopt_unknown_delivery`) unless another send to that JID is in flight (its
  receipts are parked and applied to the new message once it is stored).
* Health: `health.register("gateway", ...)` → `{status: ok|unreachable|error|degraded, reachable, fake, outbox, reason?,
  message_ar?, accounts: [{id, label, status, state, is_default, daily_cap, sends_today}]}` (`status` = CRM row,
  `state` = gateway's live view; no phone numbers: `/health` needs no session, `/api/wa/accounts` has them). Besides
  the unauthenticated `GET /health` probe, an authenticated `GET /accounts` runs: a 401 there gives `status: error,
  reason: token_mismatch` (the gateway holds another token: restart it). `degraded`: `reason: webhook_failing`
  (deliveries to the API are failing), `outbox_growing` (3 probes in a row with a growing outbox while failing) or
  `outbox_backlog` (≥ 100 waiting events). When the API itself creates `data\secrets.json` at startup while a
  gateway answers `/health`, it logs a warning and notifies «أُنشئ ملف الأسرار من جديد والبوابة تعمل».
* Tests: `gateway.set_client(fake)` installs any object with the same async methods (see `tests/fixtures/gateway.py`).

## Database access from async code

`write_lock` is a `threading.Lock`; never block on it in the event loop. Async code uses `async with
async_write_session() as s:` (lock acquired in a worker thread) or `await run_write(fn, *args)` (whole transaction in
a thread). Routes that call the gateway are `async` and authenticate with `WaUser`/`WaCtx`/`WaAdminCtx`, which do not
take the request-wide write lock, so a 20 s typing delay never blocks other writers.

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/wa/accounts` | rows + `cap_today`, `sends_today` |
| POST | `/api/wa/accounts` | admin. `{label, daily_cap?, warmup_started_on? (default today), is_default?}`; created in the gateway with **our id**; `warnings: ["gateway_unavailable"]` if it is down (created there on the first connect) |
| GET/PATCH | `/api/wa/accounts/{id}` | PATCH (admin): `label, daily_cap (null = warm-up/steady), warmup_started_on (null = restart the warm-up today), is_default` |
| DELETE | `/api/wa/accounts/{id}` | admin; 409 `wa_account_busy` unless disconnected/logged_out, 409 `has_conversations` |
| POST | `/api/wa/accounts/{id}/connect` | `{method?: qr|pairing, phone?}` → `{status, pairing_code?}` |
| GET | `/api/wa/accounts/{id}/qr` | `{qr (data URL), expires_at, pairing_code}` |
| POST | `/api/wa/accounts/{id}/pair` | `{phone}` → `{code}` |
| POST | `/api/wa/accounts/{id}/logout` · `/disconnect` | **admin**; logout wipes the session; disconnect keeps it |
| GET | `/api/wa/accounts/{id}/status` | `{account, reachable, live}`; the row is corrected when the gateway disagrees |
| POST | `/api/contacts/{id}/channels/{cid}/verify` | 400 `not_mobile` (not a phone number: e-mail, LinkedIn; mobile, 920 and landline numbers are all checkable), 409 `wa_not_connected` |
| POST | `/api/wa/check` | `{channel_ids[], account_id?}` → per-channel `{exists, jid, business_name, error}`; chunks of 100 |
| GET | `/api/conversations` | `state, account_id, assigned_user_id (or me), unread=1, intent, company_id, contact_id, unknown=1, q`; sorted by last activity. Items carry `needs_attention` (a suspected opt-out waits for the operator; `intent` is then `suspected_opt_out`, also usable as a filter) |
| GET | `/api/conversations/unknown` | the «رقم غير معروف» lane |
| GET | `/api/conversations/{id}` | `?limit=50&before=<message id>` → messages oldest→newest, `has_more`, `next_before`, `hold: {suspected_opt_out, keyword, rule, message_id, text, held_sends} \| null` |
| POST | `/api/conversations/{id}/messages` | `{text?, attachment_id?, quoted_wa_message_id?}`; 409 `opted_out`; `warnings: ["خارج ساعات العمل", "مفتاح الإيقاف الطارئ مفعّل…"]`. Waits until 20 s after the account's previous outbound message of any kind (humanised gap, SPEC 11), then the 3–8 s typing delay. Not capped; the kill switch only warns |
| POST | `/api/conversations/{id}/opt-out` | `{confirm: true, reason?}` (any user): confirms an opt-out: blocklist (reason = matched keyword + the full message + «تأكيد المشغل»), consent `opted_out`, conversation `opted_out`, waiting and `held` sends cancelled, enrollments stopped; 422 `confirm_required`, 409 `opted_out` |
| POST | `/api/conversations/{id}/release-hold` | `{resume?: false}` (any user): not an opt-out; clears `needs_attention`. Default: an ordinary reply (the stop rule cancels the held sends with reason `reply`, the recipient `skipped`, paused enrollments `stopped_reply`); `resume: true`: held sends back to `scheduled`, enrollments `active` (the dispatch pre-flight still runs). → `{conversation, released, cancelled, resumed_enrollments, stopped}`; 409 `no_hold` |
| POST | `/api/conversations/{id}/read` · `/assign` · `/attach` · `/state` | read = gateway read + `unread_count=0`; attach `{company_id, contact_id?, contact_name?}` |
| GET | `/api/today/inbox` | `{replies_waiting, awaiting_count, scheduled_today, sent_today, reply_rate_7d}` |
| GET/POST | `/api/blocklist` · DELETE `/api/blocklist/{id}` (admin) | `{value: phone or JID, reason}`; adding has the opt-out effects at once (waiting sends to that number cancelled, recipients `opted_out`, enrollments stopped) |
| POST | `/internal/wa/events` | gateway webhook (no session; HMAC) |

## Webhook

`X-Gateway-Signature: sha256=<hex>` = HMAC-SHA256(`<X-Gateway-Timestamp>` + `"."` + raw body, `webhook_secret`)
compared in constant time, and `X-Gateway-Timestamp` within 10 minutes, else 401: the timestamp is signed, so a
captured body cannot be replayed with a fresh timestamp. `X-Gateway-Event-Id` is remembered (ring of 20 000; the ids
of the last 30 minutes are flushed to `data\wa_seen_events.json` every 5 s and at shutdown, and loaded at startup, so
a restart does not reopen the replay window) and duplicates get 200; handlers are idempotent on
`messages.wa_message_id` too. Unknown types → 200 `ignored`; events of an account id the CRM does not know → 200
`{"ignored": "unknown_account"}` (logged; nothing is created). A busy database → 503 (the gateway retries); any other
handler error → 422 `event_failed` (retried 5×, then dead-lettered by the gateway so one bad payload cannot block an
account's lane).

| Event | Effect |
|---|---|
| `connection.update` | `wa_accounts.status/phone/last_connected_at`; WS `wa.connection` (incl. `qr`, `pairing_code`); notifications on `connected`, `disconnected`, `logged_out`; `disconnected`/`logged_out` pause every running campaign of the account (`stats_json.pause_reason`). An account that stays `connecting` for 30 minutes gets one notification `wa.connecting_stuck` per episode (checked by the dispatcher tick; the gateway keeps retrying every 60 s by design) |
| `message.received` | JID (`:device` stripped) → `contact_channels.wa_jid` (also `payload.lid`) → phone digits → `value_e164` (the JID is then learnt); conversation per (account, JID), unknown numbers get `company_id = contact_id = null` and the push name in `ai_summary`; message (`inbound`, status `read`), FTS, activity `wa_message` (when the company is known); state `replied` (`engaged` if an operator already replied), `unread_count+1`; cancels the person's waiting sends, stops enrollments (`stopped_reply`), marks sent campaign recipients `replied`; opt-out handling below; WS `inbox.message` (`opted_out`, `suspected_opt_out`, `needs_attention`); notification `inbox.reply` (not for opt-outs); then `hooks.run_inbound_hooks`. When a LID and a phone JID of the same chat are both known, a blocklist entry on either is copied to the other |
| `message.sent_elsewhere` | same, stored `outbound` (typed on the phone); conversation `awaiting_reply` (`engaged` after a reply); a campaign recipient of that person still `scheduled` is `skipped` and its send cancelled with reason `contacted_elsewhere`. The message counts toward the account's min gap, not its daily cap |
| `message.status` | monotonic (`queued < sent < delivered < read < played`; `failed` only from queued/sent); mirrored to `campaign_recipients` and (failed) `scheduled_sends`; `read` → `awaiting_until = read_at + followup_after_read_days` and read-relative sequence steps; `failed` → consecutive failure counter → auto-pause; WS `inbox.status`. A receipt that arrives before the sender stored the id is kept and applied when it is |
| `message.reaction` | `raw_json.reactions`, WS `inbox.reaction` |
| `contact.update` | `contact_channels.wa_business_name` (verified name, else saved/push name); unknown-lane push name |
| `call.received` | activity `call` only |

### Opt-out detection (`service.match_opt_out`)

Text, keywords (setting `opt_out_keywords`) and explicit phrases (setting `opt_out_phrases`: «أوقفوا الرسائل»،
«أوقف الرسائل»، «لا أرغب بالتواصل»، «لا أرغب في التواصل»، «لا أريد رسائل»، «إزالة من القائمة»، «الإزالة من القائمة»،
«إلغاء الاشتراك»، «احذفوا رقمي»، «إزالة رقمي»، unsubscribe، remove me، stop messaging،
«لا تراسلوني»، «لا تراسلونا»، «عدم إرسال رسائل»، «عدم إرسال أي رسائل»، «عدم التواصل»، «لا تتصلوا»، «لا تتصل
بي»، «لا تتواصلوا»، «ازالتي»، «إزالتي»، «احذفوني»، «توقفوا»، «أوقفوا التواصل»، «لا أريد أي تواصل») are normalised the
same way (alef/ya variants, ة → ه, diacritics, tatweel, case, punctuation, the definite article stripped from every
word). The new default phrases are merged once into an installed `opt_out_phrases` setting at startup
(`app.services.settings.upgrade_defaults`; phrases an admin added stay, one removed after the upgrade stays removed).
When a message word is compared with a **keyword** (not a phrase), its verb / pronoun suffix is stripped first
(وا، ني، نا، ي، كم and «و» before ني/نا; a final ت before the suffix is read as ة): «توقفوا» = «توقف»، «ازالتي» = «ازالة».

* **Automatic** (blocklist, consent `opted_out`, conversation `opted_out`, sends cancelled, enrollments stopped,
  notification «طلب إلغاء الاشتراك» with the keyword and the full message; blocklist reason = keyword + full message):
  the whole message equals a keyword or phrase («توقف»، «STOP»، «لا أرغب»); at most 3 words starting or ending with a
  keyword whose other words are courtesy words or the thing to stop («توقف من فضلك»، «stop please»، «الرجاء الإزالة»،
  «توقفوا من فضلكم»); an explicit phrase anywhere («الرجاء الإزالة من القائمة»، «لا أرغب بالتواصل، شكراً»، «خلاص لا
  تراسلوني»); «لا» + a second-person verb of messaging (ت…: راسل، تواصل، اتصل، أرسل) or «عدم» + a verb or verbal noun
  of messaging (إرسال، اتصال، تواصل، مراسلة، رسائل), rule `negation` («لا ترسلوا لي أي رسائل»، «عدم الاتصال بي»; «أنا لا
  أتصل بأرقام مجهولة» is not one). `tests/test_misc_regressions.py` holds the review's 36-reply probe plus 13 more cases:
  zero false positives.
* A question (؟/? or an interrogative first word), a negation just before the keyword («please don't stop») or a
  "not now" marker («حالياً»، «الآن»، «بعد شهرين») turns any of these into a **suspected** opt-out, and so does
  every other keyword hit («ممكن إلغاء الاجتماع وتأجيله؟»، «لا أرغب حالياً، تواصلوا بعد شهرين»، «إلغاء الطلب»).
* **Suspected**: nothing is blocklisted. The conversation gets `needs_attention` (`ai_intent_latest =
  suspected_opt_out`; triage does not overwrite it), a notification `inbox.opt_out_suspected` «طلب إلغاء محتمل» with
  the keyword and the full message, and the person's waiting campaign sends and sequence steps are **held**
  (`scheduled_sends.status = held`, `last_error = suspected_opt_out`; recipient `preflight_json.hold` + red reason
  `held`; enrollments `paused` with `stop_reason = suspected_opt_out`). The operator decides with
  `POST /api/conversations/{id}/opt-out {confirm: true}`, the AI `update` suggestion's `opt_out` accept, or
  `POST /api/conversations/{id}/release-hold`.
* The matched form is kept on the message: `raw_json.opt_out = {keyword, certain, rule}`.

The API/AI opt-out paths (`POST /api/contacts/{id}/opt-out`, consent PATCH, `POST /api/blocklist`, an accepted AI
`opt_out` suggestion) have the same campaign/sequence effects as the webhook path.

## WebSocket events

`wa.connection`, `inbox.message`, `inbox.status`, `inbox.reaction`, `inbox.conversation` (assign/state/read/attach,
opt-out confirm, release-hold), `campaign.progress` (from `app.campaigns`), plus `notification` and
`contact.opted_out` from the core.

New notification kinds: `inbox.opt_out_suspected`, `campaign.unknown_delivery` (rows closed after a
crash), `wa.connecting_stuck`, `wa.gateway_secrets`.

## Hooks for `app.ai` (`app/wa/hooks.py`)

```python
InboundHook = Callable[[Session, Conversation, Message], Awaitable[None]]
HookWriter = Callable[
    [Session, Company, Contact | None, dict], Awaitable[str | None]
]  # dict = render context
Proofreader = Callable[
    [Session, str, list[str]], Awaitable[dict | None]
]  # {"corrected_text", "changes", "tone_flags"}
register_inbound_hook(fn)
register_hook_writer(fn)
register_proofreader(fn)
await run_inbound_hooks(session, conversation, message)  # never raises
await write_hook(session, company, contact, context)  # None without a writer or on error
await proofread(session, text, placeholders)  # None without a proofreader or on error
```

Each call runs in a SAVEPOINT of the session it is given and exceptions are swallowed. Inbound hooks get the
webhook's write transaction (the write lock is held): do quick DB work, never `commit()`, never open
`write_session()`, and schedule slow work (LLM) as a background task. The hook writer and the proofreader are called
with a **read-only session and no write lock** (campaign render and recipient edits compute them first, then store
the result in a short write transaction), so they may take seconds; anything they need to persist must be written
by themselves later. `write_hook` gets the plain render context (`company`, `contact`, `research`, `sender`,
`ai_hook`).

## Schema notes

* `messages.direction` is `inbound`/`outbound` (`MessageDirection`); readers also accept `in`/`out`.
* No new columns: unknown-delivery, quoted id, reactions, push name, typing delay and the scheduled-send id live in
  `messages.raw_json`; the consecutive-failure count is in memory and in the running campaign's `stats_json`.

## Phase 4 additions

* `GET /api/messages/{id}/media` streams a message's file (inbound: the gateway media folder
  `Settings.gateway_media_dir`, default `gateway/data/media`; outbound: `data/attachments`; any other path -> 404
  `file_missing`; `Content-Disposition: inline` for image/audio/video). `MessageOut` gained `media_url`,
  `transcript`, `transcript_error`.
* `DELETE /api/conversations/{id}` (admin): `closed` / `opted_out` conversations, any state with `?force=1` (409
  `conversation_active` otherwise). Messages, their search rows and `wa_message` activities go; campaign recipients
  keep their row with `message_id = null`; AI suggestions of the conversation cascade; the blocklist stays; audited
  `conversation.delete`. `DELETE /api/wa/accounts/{id}` then works for an account whose conversations are gone.
* Voice notes (media kind `audio`): `app.voice` registers an inbound hook that transcribes them in the background
  and stores `raw_json.transcript` (see `api/README.md`, Voice). The AI triage of a voice note waits for it.
* Outbound webhooks: `inbox.reply` and `inbox.opt_out` are emitted from the webhook handlers (and from the operator's
  opt-out confirmation) through `app.integrations.events.emit`.
* Schema: `contacts.source = "whatsapp"` for contacts created by attaching an unknown number.
