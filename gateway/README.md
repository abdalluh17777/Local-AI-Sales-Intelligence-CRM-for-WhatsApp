# AI Sales CRM WhatsApp gateway

A small Node 24 + TypeScript service that owns the WhatsApp sessions (Baileys, multi-device protocol) and gives
the Python API a local HTTP contract (SPEC section 5). It holds **no business logic**: no templates, scheduling,
CRM lookups, sending policy or opt-out handling. Humanised pacing, caps, business hours and the typing duration
are decided by the API; the gateway only executes `typing_ms` when asked.

- Listens on `127.0.0.1:8821` only (loopback is enforced even if `GATEWAY_HOST` says otherwise).
- Every route except `GET /health` requires `X-Gateway-Token`.
- Events go to the API as signed webhooks, through a disk outbox that survives API and gateway restarts.
- `FAKE_WA=1` swaps Baileys for a deterministic fake driver, for API tests and UI work without a phone.
- Baileys: `@whiskeysockets/baileys` **7.0.0-rc14**, pinned exactly. This is the version npm's `latest` tag points to.
  The 6.7.x line is tagged `legacy`, needs a git dependency for libsignal and has weaker LID support.

## Running

All commands run from `gateway` after `. .\scripts\env.ps1`, which sets up
the portable Node, the npm cache and TEMP inside the project.

| Command | What it does |
|---|---|
| `npm install` | dependencies into `gateway\node_modules` (cache in `cache\npm`) |
| `npm run build` | `tsc` -> `dist\` |
| `npm start` | `node dist/server.js` (what `scripts\start.ps1` runs; stdout -> `data\logs\gateway.log`) |
| `npm run dev` | `tsx watch src/server.ts` |
| `npm test` | vitest (fake mode, random ports, temp folders under `.tmp-tests\`) |
| `npm run typecheck` | `tsc --noEmit` for `src` and `test` |
| `npm run sink` | dev webhook sink on `127.0.0.1:18820` that prints events and checks signatures |

Development without a phone:

```powershell
. .\scripts\env.ps1; cd gateway
$env:FAKE_WA = "1"; npm run dev            # API on 8820 receives the events
# or, with no API running, print the events instead:
npm run sink                               # window 1
$env:FAKE_WA = "1"; $env:API_WEBHOOK_URL = "http://127.0.0.1:18820/internal/wa/events"; npm run dev   # window 2
```

The token is `gateway_token` in `data\secrets.json`.

### Configuration (environment)

| Variable | Default | Notes |
|---|---|---|
| `GATEWAY_PORT` / `SALESAI_GATEWAY_PORT` | `8821` | `GATEWAY_PORT` wins; `0` = random (tests) |
| `GATEWAY_HOST` | `127.0.0.1` | only `127.0.0.1`, `::1`, `localhost` are accepted |
| `API_WEBHOOK_URL` | `http://127.0.0.1:8820/internal/wa/events` | |
| `FAKE_WA` | off | `1` = fake driver |
| `FAKE_FAST` | off | `1` = fake delays divided by 20 |
| `SALESAI_ROOT` | the project folder | |
| `GATEWAY_DATA_DIR` | `<root>\gateway\data` | `accounts.json`, `outbox\`, `media\` |
| `GATEWAY_AUTH_DIR` | `<root>\gateway\auth` | one folder per account (WhatsApp session) |
| `ATTACHMENTS_DIR` | `<root>\data\attachments` | second allowed root for outbound media |
| `LOG_LEVEL` | `info` | pino JSON to stdout |
| `BAILEYS_LOG_LEVEL` | `warn` | Baileys internals |
| `GATEWAY_TOKEN`, `WEBHOOK_SECRET` | from `secrets.json` | overrides (tests) |
| `WEBHOOK_BACKOFF_MS` | `2000,5000,15000,60000` | last value repeats forever |
| `RECONNECT_BACKOFF_MS` | `2000,5000,10000,30000,60000` | last value repeats |
| `CHECK_CHUNK_PAUSE_MS` | `1000` | pause between `onWhatsApp` chunks of 20 |

**Secrets.** `data\secrets.json` holds `{"session_secret","gateway_token","webhook_secret"}`.
It is shared with the API. Whichever process starts first creates it: the values are 32 random bytes in
base64url, written to a temp file and published with an exclusive hard link. On EEXIST the creator re-reads the
other file, so neither process overwrites the other. Missing keys are added and existing keys are never changed.

## HTTP contract

Base `http://127.0.0.1:8821`, JSON in and out, request bodies ≤ 1 MB, header `X-Gateway-Token: <gateway_token>`.
An empty body is accepted on every POST.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/health` (no token) | | `{ok, fake, driver, uptime_s, version, baileys_version, accounts:[{id,label,phone,status}], outbox:{pending,dead,delivered,failing_accounts}}` |
| GET | `/accounts` | | `[{id, label, phone, status}]`. The API's health check calls it with the token: a 401 means the two processes hold different secrets (`gateway: error, token_mismatch`) |
| POST | `/accounts` | `{label, id?}` | `201 {id, label, phone:null, status:"disconnected"}`. `id` is optional (`[A-Za-z0-9_-]{1,40}`), for example the API's own id. Default is 8 random chars. 409 `account_exists` |
| GET | `/accounts/{id}` | | account + status fields |
| DELETE | `/accounts/{id}` | | `204`, wipes the auth folder. 409 `account_busy` unless disconnected |
| POST | `/accounts/{id}/connect` | `{method?: "qr"\|"pairing", phone?}` | `{status}`. Idempotent while active. With `method:"pairing"` and `phone`, also `{pairing_code}` |
| GET | `/accounts/{id}/qr` | | `{qr: dataURL\|null, expires_at\|null, pairing_code\|null}` (QR kept 60 s) |
| POST | `/accounts/{id}/pair` | `{phone}` | `{code: "ABCD-EFGH"}` via `requestPairingCode` (starts the socket if needed) |
| POST | `/accounts/{id}/logout` | | `{status:"disconnected"}`. Logs out from WhatsApp (removes the linked device) and wipes the auth folder |
| POST | `/accounts/{id}/disconnect` | | `{status:"disconnected"}`. Closes the socket and keeps the session |
| GET | `/accounts/{id}/status` | | `{status, phone, name, platform, last_connected_at, last_error}` |
| POST | `/accounts/{id}/check` | `{phones:[E164]}` (1..500) | `[{phone, exists, jid}]`, in input order. `exists:null` + `error` when a chunk failed (`check_failed`) or the input is not a phone (`invalid_phone`) |
| GET | `/accounts/{id}/profile/{jid}` | | `{jid, business_name, about, name, picture_url, is_business, business:{description,category,email,website[],address}\|null}`. Each part is best effort (null on failure) |
| POST | `/accounts/{id}/presence` | `{jid, state: composing\|paused\|available\|unavailable}` | `204` |
| POST | `/accounts/{id}/send` | `{jid, text?, media?:{path, mime, caption?, file_name?}, quoted?:{wa_message_id, from_me?, text?}, typing_ms?}` | `{wa_message_id, timestamp}` |
| POST | `/accounts/{id}/read` | `{jid, wa_message_ids:[...]}` | `204` |
| POST | `/outbox/flush` | | `202 {pending}`. Retry waiting webhooks now (call it when the API starts) |
| POST | `/accounts/{id}/fake/inbound` | `{jid, text, push_name?, quoted_wa_message_id?}` | fake mode only: simulate an inbound message |

`status` is one of `disconnected | qr | connecting | connected | logged_out` (same set as `wa_accounts.status`).

**JIDs.** Only personal chats are accepted: `<digits>@s.whatsapp.net`, `<digits>@lid`, or an E.164 number,
which is converted. Groups, broadcasts and newsletters are refused with 400.

**Send details.**
- `typing_ms > 0` sends `composing`, waits `min(typing_ms, 20000)` ms, sends `paused`, then sends the message.
  The HTTP call therefore takes up to about 20 s plus the send. Set the API client timeout to at least 90 s
  (210 s for media).
- If the API disconnects during the typing wait, the message is **not** sent.
- `media.path` must be absolute, must exist, and must be inside `data\attachments` or
  `gateway\data\media`. The check is lexical and then repeated after resolving links. Anything else gets 400
  (`media_path_not_allowed`, `media_not_found` or `media_too_large` above 100 MB).
- MIME types decide the kind:
  - `image/jpeg|png|webp` are sent as images (with thumbnails via jimp).
  - `video/*` is sent as video.
  - `audio/*` is sent as audio with `ptt:false`.
  - Everything else is sent as a document. `file_name` defaults to the file's name.
- `caption` defaults to `text` (not for audio). Text is sent without a link preview.
- `quoted` uses the original message when it is still in the recent-message cache. Otherwise a stub is built
  from `wa_message_id`, `from_me` and `text`.

**Errors.** Every error looks like `{"error": {"code", "message"}}`.

| HTTP | Codes |
|---|---|
| 400 | `invalid_request`, `invalid_json`, `media_*` |
| 401 | `unauthorized` |
| 404 | `not_found`, `account_not_found` |
| 409 | `account_exists`, `account_busy`, `already_connected`, `already_paired` |
| 413 | `payload_too_large` |
| 415 | `unsupported_media_type` |
| 502 | `wa_error` (WhatsApp refused) |
| 503 | `not_connected` |
| 504 | `pairing_unavailable` (the socket was not ready for a code within 30 s) |
| 504 | `send_timeout`. The message may still have gone out, so do not blindly resend; wait for `message.status` |

## Events (gateway -> API)

Each event is POSTed to `API_WEBHOOK_URL` as:

```json
{"event_id": "01M41A1CMCAYH9FQ9V56WXTBPD", "type": "message.status", "account_id": "z2o1sb35",
 "at": "2026-10-03T16:37:28.140Z", "payload": {"account_id": "z2o1sb35", "...": "..."}}
```

Headers:
- `Content-Type: application/json`
- `X-Gateway-Event-Id` (same as `event_id`)
- `X-Gateway-Event-Type`
- `X-Gateway-Timestamp` (unix seconds of this attempt)
- `X-Gateway-Signature: sha256=<hex HMAC-SHA256 of "<X-Gateway-Timestamp>.<raw body>" with webhook_secret>`

The timestamp is part of what is signed, so a captured request cannot be replayed with a fresh timestamp. The API
verifies over the raw bytes and rejects timestamps more than 10 minutes away (it also remembers the event ids of
the last 30 minutes across restarts):

```python
signed = request.headers["X-Gateway-Timestamp"].encode() + b"." + raw_body
expected = "sha256=" + hmac.new(webhook_secret.encode(), signed, hashlib.sha256).hexdigest()
if not hmac.compare_digest(expected, request.headers["X-Gateway-Signature"]): return 401
```

(Gateway and API ship together; there is no
compatibility mode, so rebuild the gateway (`npm run build`) when updating the API.)

**Delivery semantics.**
- Every event is written to `gateway\data\outbox\<event_id>.json` first, then POSTed. The file is deleted on any
  2xx response.
- Failures retry after 2, 5, 15 and 60 s, then every 60 s forever. Retries are **in order per account**: one
  lane per account, one request in flight per lane, so a later event never overtakes an earlier one.
- Event ids are time-sortable (ULID-like, monotonic), and the outbox is replayed in id order at start-up before
  any new event.
- Delivery is **at least once**. The API must deduplicate on `X-Gateway-Event-Id`, for example with a unique
  column, and answer 2xx for duplicates.
- A payload answered with 400/413/415/422 five times in a row is moved to `outbox\dead\` and logged, so one bad
  payload cannot block an account forever. 401/403/404/5xx and network errors retry forever.
- `GET /health` shows `outbox.pending`, `outbox.dead` and the failing accounts.

### Catalogue

`connection.update`. `state` is the new account status. Optional fields: `qr` (PNG data URL) and
`qr_expires_at`, `pairing_code`, `reason`, `status_code`, `retry_in_s`, and `phone`/`name`/`platform` when
connected.

```json
{"account_id":"z2o1sb35","state":"qr","qr":"data:image/png;base64,iVBOR...","qr_expires_at":"2026-10-03T16:38:24.775Z"}
{"account_id":"z2o1sb35","state":"qr","pairing_code":"ABCD-1234"}
{"account_id":"z2o1sb35","state":"connected","phone":"+966511112222","name":"Demo Sales","platform":"smbi"}
{"account_id":"z2o1sb35","state":"connecting","reason":"connection_lost","status_code":408,"retry_in_s":5}
{"account_id":"z2o1sb35","state":"logged_out","reason":"logged_out","status_code":401}
{"account_id":"z2o1sb35","state":"disconnected","reason":"connection_replaced","status_code":440}
```

`reason` values:
- `connection_lost`, `connection_closed`, `bad_session`, `unavailable_service`, `connection_error`, `restart_required`
- `start_failed: ...`
- `qr_timeout`, `closed_before_pairing`
- `forbidden`, `connection_replaced`, `multidevice_mismatch`
- `logged_out`, `manual_logout`, `manual`

`message.received` is an inbound message. `message.sent_elsewhere` has the same shape with `from_me:true`, for
messages typed on the phone. Messages sent through `/send` are **not** echoed.

```json
{"account_id":"z2o1sb35","wa_message_id":"3EB0C1D2E3F4","jid":"966500000001@s.whatsapp.net",
 "lid":"123456789012345@lid","from_me":false,"push_name":"م. خالد","timestamp":1791045453,
 "text":"مهتم، أرسلوا التفاصيل والأسعار","quoted_wa_message_id":"3EB0AAAA",
 "media":{"path":"D:\\local-ai-sales-intelligence-crm\\gateway\\data\\media\\z2o1sb35\\3EB0C1D2E3F4.pdf","mime":"application/pdf",
          "kind":"document","file_name":"profile.pdf","size":48213},
 "raw":{"key":{"remoteJid":"123456789012345@lid","remoteJidAlt":"966500000001@s.whatsapp.net","fromMe":false,
               "id":"3EB0C1D2E3F4","addressingMode":"lid"},"type":"documentMessage"}}
```

- `jid` is always the phone-number JID when WhatsApp reveals it, mapped from a LID chat via `remoteJidAlt` or the
  LID store. `lid` is present for LID-addressed chats. If no number is known, `jid` is the `@lid` JID itself.
- `text` comes from `conversation`, `extendedTextMessage.text`, or the caption of an image, video or document. It
  is null for other types (location, contact card...). `raw.type` tells which.
- `media.kind` is `image | video | audio | document | sticker`, plus `seconds` and `ptt` for audio/video. Media
  is downloaded to `gateway\data\media\<account>\<wa_message_id>.<ext>`.
- Media over 25 MB is not downloaded and gives `"media_error":"too_large"`. Download failures give
  `media_error: "<message>"`. In both cases `media` carries the metadata without a `path`.
- Groups, status broadcasts and newsletters are skipped. So are protocol messages (deletes, edits, ephemeral
  settings), key distribution, poll votes and pins. Only live (`notify`) messages are reported, not history sync.

`message.status` is a receipt for a sent message (`from_me:true`). It is also sent with `from_me:false` when
the operator reads an inbound message on the phone. `status` is one of `sent | delivered | read | played | failed`.
Each status is sent at most once per message.

```json
{"account_id":"z2o1sb35","wa_message_id":"3EB0C1D2E3F4","jid":"966500000001@s.whatsapp.net","from_me":true,"status":"delivered","timestamp":1791045449}
```

`message.reaction`. An empty `emoji` means the reaction was removed (`removed:true`).

```json
{"account_id":"z2o1sb35","wa_message_id":"3EB0REACT","jid":"966500000001@s.whatsapp.net","from_me":false,
 "push_name":"م. خالد","timestamp":1791045500,"target_wa_message_id":"3EB0C1D2E3F4","emoji":"👍","removed":false}
```

`contact.update` is sent when a saved name, push name or verified business name changes. It is deduplicated in
memory, so expect a burst after a fresh link.

```json
{"account_id":"z2o1sb35","jid":"966500000001@s.whatsapp.net","name":null,"notify":"Khalid","verified_name":"شركة البناء"}
```

`call.received` is sent once per incoming call offer. The API only logs it.

```json
{"account_id":"z2o1sb35","jid":"966500000001@s.whatsapp.net","call_id":"CALL1","is_video":false,"offline":false,"timestamp":1791045600}
```

## Fake driver (`FAKE_WA=1`)

| Action | Behaviour |
|---|---|
| connect | `connection.update` `qr` at once (QR of `SALESAI-FAKE-<id>`). `connected` after 1500 ms with phone `+966500000000 + account index` |
| pair | code `FAKE-2026`, connected 1500 ms later |
| check | exists unless the number ends with `0`. jid `<digits>@s.whatsapp.net` |
| send | id `FAKE-<ulid>`. `sent` +200 ms, `delivered` +1200, `read` +3000 |
| …8 | stays `delivered` |
| …7 | `failed` (+200 ms) with `error:"fake-failure"` |
| reply (text sends, +5000 ms) | `1` "مهتم، أرسلوا التفاصيل والأسعار" · `2` "ليس الآن، تواصلوا بعد شهرين" · `3` "تواصلوا مع م. خالد مدير المشاريع 0551234567" · `4` "ما هي المنصة بالضبط؟ وهل تدعم التطبيق الجوال؟" · `9` "توقف". Push name "عميل تجريبي". Media sends get statuses only |
| profile | `…1`: business_name "شركة تجريبية للتطوير", about "نطور مشاريع سكنية". Others null |
| presence, read | recorded, no effect |
| logout | `logged_out` then `disconnected` |

`FAKE_FAST=1` divides every delay by 20. Timers are cancelled on disconnect, logout and shutdown.

## Sessions, reconnection and backups

- **Auth folder.** `gateway\auth\<account id>\` is the WhatsApp session (`creds.json` + signal keys). Anyone with
  a copy can read and send as that number.
  - It is excluded from git.
  - It is included in the local backup zips (`data\backups`, needed to restore without a new QR). The API's
    mirror copy (`backup.mirror_path`) leaves it out unless the setting `backup.mirror_include_auth` is true.
  - It should be readable only by the Windows user. Setting that ACL is still a TODO in `scripts\start.ps1`
    (SPEC 12).
  - Restoring a backup restores the link without a new QR, as long as the phone has not removed the device.
  - Never run the same auth folder in two places at once. WhatsApp closes one with `connection_replaced`, and
    the gateway then stops instead of fighting.
- **Reconnect policy** (per account, one socket each). What happens when the socket closes:

  | Close | Result |
  |---|---|
  | Network loss, 428, 408, 500, 503 | reconnect after 2, 5, 10, 30, 60 s (repeating 60 s), status `connecting` with `retry_in_s`. The counter resets on open |
  | 515 restart required (normal right after pairing) | reconnects immediately |
  | 401 logged out (device removed on the phone), 411 | `logged_out`, auth folder wiped, no reconnect. The next connect shows a new QR |
  | 403 forbidden (possible ban) | `disconnected` + reason, no reconnect |
  | 440 replaced | `disconnected` + reason, no reconnect |
  | Unpaired socket closes (QR never scanned) | `disconnected` `qr_timeout`, no QR loop |

  The `connecting` retry loop is unbounded **by design** (a network outage can last hours and the session must
  come back by itself). The gateway does not judge it; the API notifies the operator once per episode when an
  account has been `connecting` for 30 minutes (`wa.connecting_stuck`).
- **Restarts.** Accounts that were connected reconnect automatically on gateway start (`auto_connect` in
  `accounts.json`), if a paired session exists. An explicit disconnect or logout clears the flag.
- **Crashes.** An uncaught exception is logged (`fatal`) and the process exits with code 1 instead of running on
  in an unknown state; `scripts\supervise.ps1` restarts it. Nothing is lost: every event is already in the disk
  outbox and is replayed at the next start, and sessions reconnect from `gateway\auth`. Unhandled promise
  rejections are only logged.
- `fetchLatestBaileysVersion()` (cached 6 h) asks GitHub for the WhatsApp Web version Baileys currently targets.
  If GitHub is unreachable it falls back to the bundled version after 8 s.

## Ban-risk notes (read before the first campaign)

- Use a **dedicated WhatsApp Business number**: a Saudi 05 SIM kept in a phone that stays online now and then.
  Never use a personal number. Link it as a companion device (QR or pairing code).
- This is the unofficial multi-device protocol. WhatsApp can restrict or ban numbers that behave like bulk
  senders. The gateway does nothing to hide that. It sends what it is told, when it is told.
- **All humanisation is the API's job** (SPEC 6 and 11): business hours, warm-up caps (15/30/50 per day), a
  ≥ 90 s gap with ±40 % jitter, a 3–8 s `typing_ms`, no links in first messages, sender identity and an opt-out
  hint, and an immediate stop on reply or opt-out.
- Keep bulk `check` calls modest. The gateway checks 20 numbers per request with a 1 s pause, but thousands of
  lookups in a burst are a known risk signal.
- `markOnlineOnConnect` is off, so the phone keeps receiving notifications. No history is synced. Read receipts
  are sent only when the API calls `/read`.
- Watch `connection.update` reasons. A `forbidden` (403) or repeated `logged_out` means: stop campaigns and check
  the phone.

## Layout

```
gateway\
  src\server.ts    Fastify app, routes, token check, driver host, entry point
  src\config.ts    env + data\secrets.json        src\log.ts      pino
  src\accounts.ts  registry -> data\accounts.json  src\types.ts    shared types, GatewayError
  src\driver.ts    WaDriver interface               src\wa.ts       Baileys driver
  src\fake.ts      fake driver                      src\webhook.ts  signed delivery + disk outbox
  src\media.ts     media roots, MIME mapping        src\util.ts     ulid, atomic writes
  dev\webhook-sink.mjs   dev event printer
  test\            vitest: http (fake mode), webhook/outbox, config/helpers, Baileys driver with a mocked socket
  data\            runtime (gitignored): accounts.json, outbox\, outbox\dead\, media\
  auth\            WhatsApp sessions (gitignored, secret)
```
