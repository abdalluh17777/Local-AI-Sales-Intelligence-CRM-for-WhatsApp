# AI Sales CRM: specification

The functional and technical contract of the project. Code comments refer to it by section number (for example
"SPEC 6"). The product being sold in the examples, **معمار**, is fictional: a handover and maintenance platform for
real-estate developers. Replace `knowledge/` with your own product to use the CRM for something else.

Paths are relative to the project folder. Tools, caches, models, data and backups all live inside it
(`scripts/env.ps1`); the only deliberate exception is the optional backup mirror.

---

## 0. Decisions

| Topic | Decision |
|---|---|
| Users | Several named operator accounts, **one active operator at a time**, shift-based. Every write records the actor. No concurrent-editing features. |
| Data entry | Companies and contacts are entered and enriched **by people**. The system makes entry fast and clean; it never scrapes. |
| Primary job | **First-contact WhatsApp campaigns**, scattered inside a chosen time window, from text templates rendered per company, with AI-personalised sentences. |
| AI role | Proposes, never decides. Reads replies, drafts, proofreads, suggests contacts and record updates, summarises. The only automatic sends are campaign and sequence messages approved beforehand in the review grid. |
| WhatsApp link | QR or pairing code from the operator's phone (a dedicated WhatsApp Business number is recommended). Unofficial multi-device protocol via Baileys. |
| Locality | Everything runs on one PC. Internet is used only by WhatsApp and by the integrations the admin turns on. The LLM never leaves the GPU. |

## 1. Goals and non-goals

**Goals**
1. A complete CRM: companies, contacts, deals/pipeline, activities timeline, tasks, notes, attachments, tags, custom fields, saved views, import/export, dedupe/merge, reports, audit log, backups.
2. Campaign engine with time-window scattering, per-recipient dynamic rendering, pre-flight checks, live monitor, pause/resume, safety policy.
3. Unified WhatsApp inbox linked to companies and contacts, multi-account ready.
4. AI assistant layer with team-written memory: proofreading, opening drafts, reply triage, multi-option replies, contact suggestions, record-update suggestions, summaries, shift handover.
5. Conversion tracking from first message to won deal, attributable to template variants and campaigns.

**Non-goals (v1)**
- Official WhatsApp Cloud API, SMS, LinkedIn automation.
- Cloud sync, multi-tenant, mobile native app (the web UI must be responsive instead).
- Autonomous AI replies to customers.
- Web scraping of company data.

## 2. Technology stack (final)

| Layer | Choice | Why | Rejected |
|---|---|---|---|
| Backend | **Python 3.12, FastAPI, Uvicorn**, managed with `uv` | Async; Pydantic v2 schemas feed the OpenAPI client; Python owns openpyxl, faster-whisper and the Ollama client. | Node/Nest (would lose Python AI/Excel tooling), Django (sync, heavier). |
| Database | **SQLite (WAL) + FTS5** via **SQLAlchemy 2 + Alembic** | Single operator → zero-admin, file backups, fast. FTS5 with Arabic normalisation for global search. Alembic migrations keep a PostgreSQL exit open by config. | PostgreSQL now (admin cost with no concurrency need). |
| Background work | **In-process asyncio dispatcher** reading `scheduled_sends` from SQLite every 20 s | Restart-safe because state is in the DB; no broker. | Celery/Redis/RQ (infrastructure for nothing). |
| WhatsApp gateway | **Node 24 + TypeScript + Baileys** (`@whiskeysockets/baileys`), Fastify HTTP, pino logs, file auth state | Largest community, fastest fixes when the protocol changes, no browser, QR and pairing-code, multi-device so the phone can be offline. Isolated process so breakage never touches the CRM. | whatsapp-web.js (Chromium, heavier), neonize/whatsmeow (smaller community). |
| Frontend | **React 19 + TypeScript + Vite**, **Tailwind CSS v4**, **shadcn/ui** (Radix), **TanStack Query + TanStack Table**, react-router, dnd-kit (Kanban), react-hook-form + zod, Recharts, date-fns-tz | A full CRM needs data grids, Kanban, 3-pane inbox, wizards, live updates. RTL via `dir="rtl"` and logical CSS. Built assets are served by FastAPI, so production is one Python process plus the gateway. | Vanilla JS (does not scale to a CRM), Streamlit, HTMX, Svelte (smaller RTL-ready component ecosystem). |
| API client | **openapi-typescript** generated from FastAPI's OpenAPI | One source of truth for shapes. | Hand-written fetch wrappers. |
| Realtime | FastAPI **WebSocket** to the browser; gateway → API via **HTTP webhook** on localhost with HMAC secret and a disk outbox | Simple, restart tolerant. | Polling, Socket.IO. |
| LLM | **Ollama**, model alias `crm-assistant` (configurable with `CRM_MODEL`), `format` JSON schema for every structured job, `think:false` default | One copy in VRAM and one set of runner options, so the model is never reloaded. | A second model name (double VRAM), cloud APIs (locality). |
| Speech | **faster-whisper large-v3-turbo** on GPU | Voice notes in and post-call memos. | Cloud STT. |
| PDF | **Playwright Chromium** print-to-PDF from HTML templates | Correct Arabic shaping and RTL layout. | WeasyPrint (GTK on Windows), reportlab (Arabic shaping pain). |
| Auth | Local accounts, **argon2** password hashes, signed session cookies, roles `admin` / `operator` | Enough for one PC on a LAN. | OAuth/SSO. |
| Fonts | Bundled **IBM Plex Sans Arabic** (UI) and **Noto Sans Arabic** (fallback) | Offline, legible Arabic numerals. | Google Fonts CDN (offline break). |
| Tests | **pytest** (domain, API), **Playwright** (UI smoke), fake Ollama and fake gateway servers | Fast and deterministic, with no phone and no GPU. | — |
| Process control | `START_CRM.bat` → `scripts/start.ps1` (Ollama GPU-only, gateway, API, browser) with crash restart loop | One click on a desktop PC. | pm2, Docker (GPU and desktop integration on Windows). |

**Fixed ports:** API `8820`, gateway `8821`, Vite dev `5173`, Ollama `11434`.

## 3. Architecture

```
┌──────────────┐  HTTPS/LAN  ┌──────────────────────────────┐   HTTP   ┌──────────────────────┐
│  Browser UI  │◄──────────►│  FastAPI  (api/)              │◄────────►│ Ollama (GPU only)    │
│  React/TS    │  WS events  │  REST + WS + static web build │          │ local model (9B)     │
└──────────────┘             │  domain services             │          └──────────────────────┘
                             │  campaign dispatcher (asyncio)│
                             │  ai jobs │ whisper            │  HTTP    ┌──────────────────────┐
                             │  SQLite WAL + FTS5           │◄────────►│ Gateway (gateway/)   │
                             └──────────────────────────────┘ webhook  │ Node + Baileys       │
                                                                       │ auth state on disk   │
                                                                       └──────────┬───────────┘
                                                                                  │ WhatsApp multi-device
                                                                                  ▼
                                                                           operator's phone number(s)
```

**Process model:** one API process (Uvicorn, single worker, asyncio), one gateway process, Ollama already running or started by the launcher. The dispatcher, WebSocket hub and AI job runner live inside the API process. SQLite writes are serialised by the process; WAL lets reads continue.

**Repository layout**

```
Local-AI-Sales-Intelligence-CRM-for-WhatsApp\
  START_CRM.bat
  scripts\            setup, start, stop, demo, dev, update, backup, doctor, verify
  api\
    pyproject.toml    (uv) fastapi, uvicorn, sqlalchemy, alembic, pydantic, httpx, argon2-cffi, openpyxl, jinja2, python-multipart, websockets
    alembic\
    app\
      main.py         app factory, static mount, WS hub
      core\           config, security, logging, errors (Arabic-safe messages)
      db\             engine, session, FTS triggers
      models\         SQLAlchemy models (section 4)
      schemas\        Pydantic I/O
      services\       companies, contacts, deals, tasks, activities, imports, exports, dedupe, search, settings, shifts, backups
      wa\             gateway client, webhook receiver, conversation service
      campaigns\      templates (Jinja sandbox + spin), scheduler, dispatcher, policy, preflight
      ai\             ollama client, jobs, prompts/*.md, output schemas, memory bundler
      routers\        one router per module
    tests\
  gateway\
    package.json      baileys, fastify, pino, zod, tsx
    src\              server.ts, accounts.ts, wa.ts, outbox.ts, webhook.ts
    auth\             (gitignored) one folder per WhatsApp account
  web\
    vite.config.ts, src\{app, routes, features\*, components\ui, lib\api (generated), lib\i18n}
  knowledge\
    product\*.md      product facts (section 16)
    style\*.md        tone, signature, forbidden phrases, best messages
  data\               (gitignored) crm.sqlite, attachments\, backups\, logs\
  docs\               this spec, DESIGN.md, QA.md, ADRs, templates, screenshots
```

## 4. Data model

All tables have `id` (ULID string), `created_at`, `updated_at`, and where meaningful `created_by` / `updated_by` (user id). Timestamps stored UTC, displayed Asia/Riyadh.

**Identity and shifts**
- `users` — name, email, password_hash, role, is_active, last_login_at
- `shifts` — user_id, started_at, ended_at, handover_note, ai_summary_json
- `sessions` — token hash, user_id, expires_at, ip

**CRM core**
- `companies` — name, name_normalized, legal_name, type, city, region, website, linkedin, general_phone, general_email, lifecycle_stage (`lead | contacted | qualified | opportunity | customer | lost | excluded`), audit_class (`A1 A2 B C E X`), fit_score, targeting_decision, owner_user_id, source, is_archived, research_json (every original workbook column, verbatim), notes_summary
- `custom_fields` / `custom_field_values` — entity_type, key, label_ar, type, options
- `tags`, `entity_tags` (entity_type, entity_id, tag_id)
- `contacts` — company_id, full_name, name_normalized, role, is_decision_maker, preferred_language, preferred_channel, preferred_time, consent_status (`unknown | implied_b2b | opted_out`), opted_out_at, notes
- `contact_channels` — contact_id, kind (`mobile | landline | unified920 | email | linkedin`), value_raw, value_e164, is_primary, wa_jid, wa_checked_at, wa_exists, wa_business_name, source, confidence
- `pipelines`, `pipeline_stages` — ordered stages with probability and `is_won` / `is_lost`
- `deals` — company_id, primary_contact_id, pipeline_id, stage_id, title, plan (`basic | professional | enterprise | trial`), value_sar, probability, expected_close_on, lost_reason, won_at, lost_at, owner_user_id
- `activities` — polymorphic timeline rows: kind (`wa_message | call | email | meeting | note | task_done | stage_change | field_change | campaign_send | ai_suggestion_applied | import`), company_id, contact_id, deal_id, ref_table, ref_id, summary, payload_json, occurred_at, actor_user_id
- `notes` — entity ref, body_md, is_pinned
- `tasks` — title, description, due_at, priority, status, kind (`call | followup | demo | send | other`), company_id, contact_id, deal_id, assignee_user_id, completed_at, reminder_at, recurrence_rule
- `attachments` — entity ref, file_name, mime, size, sha256, stored_path
- `saved_views` — entity_type, name, filters_json, columns_json, sort_json, owner_user_id, is_shared
- `products` — plan name, monthly_sar, annual_sar, limits_json (seeded by `services/seed.py`)
- `quotes` — deal_id, number, items_json, totals, pdf_path, status

**WhatsApp**
- `wa_accounts` — label, phone_e164, status (`disconnected | qr | connecting | connected | logged_out`), last_connected_at, daily_cap, warmup_started_on, is_default
- `conversations` — wa_account_id, contact_channel_id (nullable until matched), company_id, contact_id, wa_jid, state (`new | awaiting_reply | replied | engaged | closed | opted_out`), awaiting_until, last_inbound_at, last_outbound_at, unread_count, assigned_user_id, ai_summary, ai_intent_latest
- `messages` — conversation_id, direction, wa_message_id, body, media_path, media_mime, status (`queued | sent | delivered | read | played | failed`), status_at, error, template_id, template_variant_id, campaign_id, sequence_step_id, rendered_from_json, raw_json, sent_by_user_id, occurred_at
- `blocklist` — value_e164 or wa_jid, reason, source (`opt_out_keyword | manual | bounce`), created_by

**Campaigns and templates**
- `templates` — name, channel, purpose (`opening | followup | value | breakup | reply | quick`), audience_class (nullable), body (Jinja + spin syntax), variables_json, requires_ai_hook, is_active, performance cache (sent, replied, reply_rate)
- `template_variants` — template_id, label (A/B/C), body, weight
- `campaigns` — name, status (`draft | review | scheduled | running | paused | completed | aborted`), audience_filter_json, template_id, personalization_mode (`variables | variables+ai_hook | ai_full_draft`), approval_mode (`review_all | review_flagged`), window_start, window_end, business_hours_json, wa_account_ids_json, daily_cap, min_gap_seconds, jitter_pct, no_links_first, dedupe_days, created_by, launched_at, launched_by, stats_json
- `campaign_recipients` — campaign_id, company_id, contact_id, contact_channel_id, variant_id, rendered_text, ai_hook, preflight_json (traffic light + reasons), status (`pending | approved | excluded | scheduled | sent | delivered | read | replied | failed | skipped | opted_out`), send_at, message_id
- `scheduled_sends` — recipient_id or enrollment_step ref, wa_account_id, send_at, status, attempts, last_error, locked_at
- `sequences`, `sequence_steps` — ordered steps with delay rule (`days_after_send | days_after_read`), template_id, stop_on_reply (always true)
- `enrollments` — sequence_id, company_id, contact_id, current_step, state (`active | paused | stopped_reply | completed | stopped_manual`), next_run_at

**AI**
- `memory_documents` — kind (`product | style | faq | objection | playbook | company_note`), company_id (nullable), title, body_md, version, is_active, source_url, verified_on
- `ai_jobs` — kind, input_ref_json, prompt_version, model, status, latency_ms, tokens_in/out, output_json, error
- `ai_suggestions` — job_id, kind (`reply | opening | proofread | contact | update | summary | variant`), conversation_id/company_id refs, payload_json, decision (`pending | accepted | edited | rejected`), decided_by, decided_at, final_text

**System**
- `audit_log` — actor, action, entity, before_json, after_json, at, ip
- `imports` — file_name, sheet, mapping_json, rows_detected/imported/updated/skipped, duplicates_json, backup_path
- `settings` — key, value_json (sending policy, business hours, AI options, backup options)
- `notifications` — user_id, kind, title, body, link, read_at

FTS5 virtual tables: `companies_fts(name_normalized, city, research_text)`, `contacts_fts(name_normalized, role, channels)`, `messages_fts(body)`. Normalisation (`core/normalize.py`): alef/ya unification, diacritics removal, Arabic-Indic digits, Saudi phone to E.164.

## 5. Gateway contract (Node ↔ API)

Base `http://127.0.0.1:8821`, header `X-Gateway-Token`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | process alive, accounts summary |
| GET | `/accounts` | list accounts and states |
| POST | `/accounts/{id}/connect` | start session; returns pairing method; QR frames delivered as `connection.qr` events |
| POST | `/accounts/{id}/logout` | log out and wipe auth folder |
| GET | `/accounts/{id}/status` | connected, phone, battery/platform if available |
| POST | `/accounts/{id}/check` | body `{phones: [E164]}` → `[{phone, exists, jid}]` via onWhatsApp |
| GET | `/accounts/{id}/profile/{jid}` | business profile, push name, about, picture URL |
| POST | `/accounts/{id}/presence` | `{jid, state: composing|paused|available}` |
| POST | `/accounts/{id}/send` | `{jid, text | media{path,mime,caption}, quoted?, typing_ms}` → `{wa_message_id, timestamp}` |
| POST | `/accounts/{id}/read` | mark messages read |

Events the gateway POSTs to `http://127.0.0.1:8820/internal/wa/events` (HMAC-SHA256 over body, retried from a disk outbox until `200`):
`connection.update {state, qr?, reason?}`, `message.received {jid, wa_message_id, text, media?, timestamp, push_name}`, `message.status {wa_message_id, status, timestamp}`, `contact.update {jid, name}`, `call.received {jid}` (logged only).

The gateway holds **no business logic**: no templates, no scheduling, no CRM lookups.

## 6. Campaign engine

**Definition (wizard, 6 steps):** 1 الجمهور — saved view or filter (class, city, tag, has verified mobile, not contacted in N days) → recipient list with one contact channel each (rule: decision maker's verified mobile, else primary verified mobile, else excluded with reason). 2 القالب — template + variants, weights. 3 التخصيص — variables mapping, AI hook on/off, preview on 5 random recipients. 4 الجدول الزمني — window, business days/hours, accounts, daily cap, min gap, jitter; the planner shows the computed timeline and refuses windows too small for the safe policy. 5 الفحص والمراجعة — review grid with every final text, traffic light, inline edit, exclude; proofreading runs here. 6 الإطلاق — summary, confirmation, launch.

**Scheduling algorithm** (deterministic given a seed stored on the campaign):
1. Build the list of sendable minutes inside the window intersected with business hours and days, minus already-reserved slots for the chosen accounts.
2. Capacity check: `len(recipients) <= min(available_minutes * 60 / min_gap, sum(daily_cap over days))` else reject with the smallest sufficient window suggested.
3. Spread: the first send at the span start + `uniform(0, min_gap)`, then ideal offsets `k * span / N` (k = 1…N-1); add jitter `uniform(-jitter_pct, +jitter_pct) * span / N`; snap into business hours; enforce `min_gap` between consecutive sends per account; distribute across accounts round-robin weighted by remaining daily cap.
4. Persist one `scheduled_sends` row per recipient; recipient status `scheduled`.

**Dispatcher loop (every 20 s):** pick due rows where account is `connected`, campaign `running`, policy allows (hours, cap, kill switch off); lock row; re-run pre-flight (blocklist, dedupe, opt-out, number still verified); send `presence composing` for 3–8 s; call `/send`; store `messages` row; update recipient `sent`. Failure → retry twice with 2 and 10 minute backoff, then `failed`. Three consecutive failures on one account or a `connection.update close` → campaign `paused`, notification, nothing else sent until a human resumes.

**Rendering:** Jinja2 `SandboxedEnvironment` with a whitelisted variable set (`company.*`, `contact.*`, `research.*`, `sender.*`, `ai_hook`), `{% if %}` blocks, and spin syntax `{أ|ب|ج}` resolved with a per-recipient seeded RNG so a re-render is stable. Render once at review time, store `rendered_text`; the dispatcher sends exactly what was approved.

**Pre-flight traffic light per recipient:** green = verified mobile, not blocklisted, no message in `dedupe_days`, all variables filled, proofread passed (the text written for the recipient: AI hook, operator edit — the template's own wording is proofread in the template editor; data values are never changed), no link if `no_links_first`; yellow = unverified number or proofread suggestions pending; red = blocklisted, opted out, missing channel, duplicate company in the same campaign. Red cannot be approved.

**Stop rules:** inbound reply from the recipient cancels every pending scheduled send to them (sequences too) and moves the conversation to `replied`. Opt-out keyword (`توقف`, `لا أرغب`, `إلغاء`, `ازالة`, `stop`, `unsubscribe`, configurable) → blocklist, conversation `opted_out`, polite closing template offered to the operator, never sent automatically.

## 7. Conversations and inbox

Conversation state machine: `new → awaiting_reply (awaiting_until = send_at + policy.wait_days, recomputed from read receipt when read) → replied (AI triage fires) → engaged (operator replied) → closed | opted_out`. Timeout of `awaiting_until` without reply raises a "متابعة مقترحة" task with a drafted follow-up (not sent).

Matching: inbound `jid` → `contact_channels.wa_jid`; unknown → "رقم غير معروف" lane with AI-extracted name and a search box to attach to a company/contact or create one. Two contacts of one company show as one company thread with per-contact tabs.

Every inbound and outbound message becomes an `activities` row automatically. Operators never log WhatsApp manually.

## 8. AI layer

**Client:** `ai/llm.py` (httpx, streaming, `json_chat` with `format` schema, `status()` GPU check). Do not pass `num_ctx` (Modelfile default applies, so no runner reload). Temperature 0.2 for triage/proofread/extract, 0.7 for drafts/variants. `think` off by default; a setting enables it for triage only.

**Jobs (each has `prompts/<job>.md` with version header and `schemas/<job>.json`):**

| Job | Input | Output (schema) | Trigger |
|---|---|---|---|
| `proofread` | text, placeholder list, style memory | corrected_text, changes[{from,to,reason}], tone_flags[], structure_ok | before any send; template save; review grid |
| `hook_sentence` | company memory, contact | sentence, cited_field | campaign personalisation |
| `opening_drafts` | memory bundle, contact, referrer? | drafts[3]{style, text, cited_fact} | company page, contact card |
| `reply_triage` | last N messages, memory bundle | intent (enum: interested, wants_details, wants_price, wants_demo, not_now, not_interested, wrong_person, redirect_to, question, opt_out, other), interest_score, entities{names, roles, phones, emails, dates, projects, objections}, summary, suggested_replies[3]{label, text}, suggested_updates{stage?, next_followup?, tasks[], new_contact?, deal?}, needs_attention | every inbound message |
| `contact_extract` | pasted text | contacts[{name, role, phones, emails, confidence}] | quick-add paste box |
| `thread_summary` | conversation | summary, open_questions, next_step | on demand, nightly for active |
| `template_variants` | template, style | variants[3] | template editor |
| `objection_answer` | question, product memory | answer, cited_facts[] | inbox side panel |
| `shift_summary` | shift activities | done[], pending[], risks[], handover_text | shift end |
| `daily_digest` | yesterday + today | digest_md | shift start |
| `call_note_structure` | whisper transcript | interaction{outcome, next_action, contacts[]} | voice memo upload |

**Memory bundle (assembled in this order, token-budgeted to ~6k):** style → product sections relevant to the intent/keywords → company (research_json highlights: المشروع/الحالة, المخاطر قبل التواصل, الإجراء المقترح, التصنيف, notes) → contact → what was already sent to this contact (campaign history) → last 10 messages. Everything the model may state about the product must exist in `memory_documents` of kind `product`/`faq`; the prompt forbids prices, limits, dates or promises not present there and asks for `cited_fact`.

**Guardrails:** placeholders preserved byte-for-byte in `proofread`; output language Arabic (MSA, professional, light Saudi register) unless the thread is English; max lengths per job; every suggestion lands in `ai_suggestions` and is applied only by an explicit accept; accepted/edited/rejected decisions are kept for later prompt tuning.

**Model health:** settings page shows Ollama version, model installed/loaded, VRAM share, p50 latency per job; a red banner when the model is unloaded or on CPU (GPU-only policy).

## 9. UI structure

**Shell:** RTL, sidebar on the right, top bar with global search (`Ctrl+K` command palette: companies, contacts, messages, actions), shift badge (who is on shift, elapsed), notification bell, model health dot, WhatsApp connection dot per account. Light and dark themes. Keyboard-first on the Today and Inbox screens.

**Navigation and screens**

1. **اليوم** — KPI strip (ردود تنتظر، متابعات اليوم، متأخرة، رسائل مجدولة اليوم، معدل الرد 7 أيام). Three lanes: ردود تنتظر (with intent badges), متابعات مستحقة, جديد للتواصل (sorted by class, score, verified mobile). Shift panel: start/end shift, handover note, AI digest. Keys: `A` approve, `S` skip, `Z` snooze, `Enter` open.
2. **صندوق الوارد** — three panes: list (filters: account, state, intent, assigned, unread; search), thread (bubbles, status ticks, media, quoted replies, quick replies, template picker, proofread button, voice note transcript), side panel (company and contact cards, deal, tasks, AI cards: suggested replies ×3 with "استخدام" / "تعديل", suggested contact "إضافة", suggested updates "اعتماد الكل", thread summary, objection answer box).
3. **الشركات** — TanStack grid with saved views, column chooser, filters by class/city/stage/tag/custom fields, bulk actions (add to campaign, tag, assign, export). Detail page header (name, class badge, score, stage, owner, next action) and tabs: نظرة عامة (research fields rendered as cards incl. المخاطر قبل التواصل), جهات الاتصال, المحادثات, الخط الزمني, الصفقات, المهام, الملفات, الذاكرة (company notes the model reads), سجل التغييرات.
4. **جهات الاتصال** — grid, quick-add drawer with paste box (`contact_extract`), channel editor with verify-on-WhatsApp button and result badge, consent status, decision-maker toggle.
5. **الصفقات** — Kanban per pipeline with dnd-kit, table view, deal page with plan selector (basic/professional/enterprise/trial), value auto-filled from `products`, quote generator (PDF), won/lost dialogs with reasons.
6. **الحملات** — list with status chips and live counters; wizard (section 6); monitor page: timeline chart of scheduled vs sent, per-recipient table with status, live log, pause/resume/abort, "أرسل التالي الآن" for manual pacing; results tab (sent, delivered, read, replied, opted out, by variant).
7. **التسلسلات** — sequence builder (steps, delays, templates), enrollments table, stop reasons.
8. **القوالب** — editor with variable chips, `{% if %}` helpers, spin syntax helper, live preview against a chosen real company, proofread, generate variants, per-template stats (sent, reply rate by variant).
9. **المهام والتقويم** — list, board, week calendar, reminders, ICS export.
10. **التقارير** — funnel by class/city/campaign/variant, reply-time heatmap (hour × weekday), activity per operator/shift, pipeline forecast, campaign comparisons. Recharts; every chart has a table toggle and CSV export.
11. **الذاكرة والمعرفة** — editable documents by kind (product, style, FAQ, objections, playbooks), version history, "verified on" date, re-verify reminder monthly, test box ("اسأل الذاكرة").
12. **الإعدادات** — حسابات واتساب (QR panel, pairing code, status, logout, daily cap, warm-up start), سياسة الإرسال, ساعات العمل, المستخدمون والورديات, خطوط المبيعات والمراحل, الحقول المخصصة, الوسوم, قائمة المنع, الذكاء الاصطناعي (model, temperature, think on triage, health), النسخ الاحتياطي, الاستيراد والتصدير, سجل التدقيق.

**Design system:** `docs/DESIGN.md`: 8-pt spacing, 12 px radius, one accent (green), semantic status colors (green sent/delivered, blue read, amber waiting, red failed/opt-out), Arabic numerals as Western digits for data, Arabic-Indic allowed in prose. Fonts bundled locally.

## 10. Functions by module

**Companies** create/edit/archive, research fields preserved and searchable, custom fields, tags, owner, lifecycle stage, class, score and targeting decision, saved views, bulk edit, bulk add-to-campaign, merge duplicates (field-level choice, relations re-pointed), export filtered to Excel/CSV, change history.
**Contacts** multi-contact per company, multi-channel per contact, Saudi normalisation to E.164, landline/920 detection (channel = call, never WhatsApp), WhatsApp verify, business-name capture, consent and opt-out, decision-maker flag, paste-to-fields extraction, dedupe by phone/email/name.
**Deals** pipelines, Kanban, probability, plan and value from products, expected close, won/lost reasons, quotes PDF, forecast.
**Timeline** unified per company/contact/deal, filters by kind, pinned notes, attachments, manual call/email/meeting logging with outcome and next action.
**Tasks** CRUD, assignee, due, priority, kind, recurrence, reminders, snooze, from AI suggestion, calendar, ICS.
**Import/Export** wizard (sheet detection, header row, mapping Arabic/English, preview, validation, duplicate decisions, append/update modes, import log, backup before write); unknown columns are kept in `research_json`; export companies, contacts, campaign results, full backup.
**WhatsApp** multi-account, QR/pairing, status, verify numbers in bulk, inbox, send text/media/quoted, read receipts, typing presence, unknown-number lane, attach to company/contact, blocklist, auto-logging.
**Templates** library, variables, conditionals, spin, variants, preview on real data, proofread, variants generator, performance stats.
**Campaigns** wizard, planner, review grid, pre-flight, dispatcher, pause/resume/abort, monitor, results, per-variant attribution, re-run excluded recipients.
**Sequences** steps with send/read-relative delays, enrollment from campaign results or manually, stop on reply/opt-out, pacing by the same policy.
**AI** proofread and organise, opening drafts, hook sentences, reply triage with multi-option replies, contact suggestion, record-update suggestion with one-click apply, thread summary, objection answers from memory, template variants, shift summary, daily digest; voice note transcription and call-note structuring.
**Memory** documents by kind, versions, verification dates, company notes, "ask memory" test box, seed from `knowledge/` on first run.
**Reports** funnel, reply heatmap, campaign comparison, operator/shift activity, forecast, CSV export.
**Shifts and users** accounts, roles, start/end shift, handover note, AI handover, actor on every write, audit log viewer.
**Operations** launcher, health page, rotating logs, nightly backup zip (SQLite + gateway auth + attachments) to `data/backups` and an optional mirror path, restore with confirmation and safety copy, retention.
**Search** global FTS over companies, contacts, messages with Arabic normalisation; command palette.
**Notifications** in-app and browser desktop notifications for inbound replies, campaign pauses, disconnects, due follow-ups.
**API** bearer tokens with read/write scopes on every `/api/*` route, signed outbound webhooks (6 events, retries after 2, 5, 15 and 60 minutes), website lead intake (`POST /api/intake/lead`).
**E-mail and voice** SMTP sending with AI drafts and `mailto:` fallback; voice notes and call memos transcribed on the GPU with faster-whisper. Reading replies over IMAP is not implemented.

## 11. Sending policy defaults (editable in settings)

| Setting | Default |
|---|---|
| Business days / hours | Sunday–Thursday, 09:30–16:30 Asia/Riyadh |
| Warm-up new conversations per day | week 1: 15, week 2: 30, then 50 |
| Replies to existing conversations | not capped, humanised gap ≥ 20 s |
| Minimum gap between new sends per account | 90 s, jitter ±40 % |
| Typing presence before send | 3–8 s |
| Links in first message | not allowed |
| Dedupe window | 14 days per number across campaigns |
| Wait before follow-up suggestion | 3 days after read, 5 days after send if never read |
| Pause triggers | connection lost, 3 consecutive failures, operator kill switch |
| Opt-out keywords | توقف، لا أرغب، إلغاء، ازالة، stop، unsubscribe |
| Identity | every opening template includes sender name, company and a one-line opt-out hint |

## 12. Security and compliance

Local accounts only; cookies `HttpOnly`/`SameSite=Strict`; API bound to `0.0.0.0` only when LAN access is enabled in settings, otherwise `127.0.0.1`. Gateway bound to `127.0.0.1` always, shared token. WhatsApp auth folders readable only by the Windows user (ACL set by `start.ps1`). Audit log on every write. Attachments stored outside the web root with random names. Saudi anti-spam practice: B2B business numbers, sender identity in every first message, opt-out honoured within one message, blocklist permanent.

## 13. Operations

- `START_CRM.bat` → `scripts/start.ps1`: start Ollama GPU-only if `http://127.0.0.1:11434/api/version` is down (`scripts/start-ollama.ps1`), ensure the model exists, start gateway (`node dist/server.js`), start API (`uv run uvicorn`), wait for `/health`, open browser at `http://127.0.0.1:8820`. Crash → restart with backoff, logged.
- Logs: `data/logs/api.log`, `gateway.log`, rotating 5 × 5 MB.
- Backups: nightly 02:00 and before every import/restore/migration; verified by reopening the SQLite copy.
- Updates: `scripts/update.ps1` runs `uv sync`, `npm ci`, `alembic upgrade head`, `npm run build`.

## 14. Testing

- `api/tests`: domain (normalisation, phone E.164, dedupe, import mapping), scheduler (capacity, spread, jitter determinism, business hours), dispatcher (policy, retries, pause), rendering (variables, conditionals, spin determinism, placeholder preservation), AI jobs against a fake Ollama returning canned JSON, gateway client against a fake gateway, auth and audit.
- `gateway/tests`: contract tests with a mocked Baileys socket.
- `web`: Playwright smoke on the 12 screens with fake API fixtures, RTL screenshot checks.
- `api/tests/acceptance`: one end-to-end scenario on an isolated stack.
- Manual QA checklist in `docs/QA.md`.

## 15. Acceptance

- **CRM:** an operator can log in, start a shift, find any company in under a second, add a contact with a normalised mobile, log a call, create a task, export to Excel and restore a backup.
- **WhatsApp and campaigns:** link a number by QR, verify numbers in bulk, build a campaign spread over several business days, see the planned timeline, approve it, watch sends and receipts arrive, receive a reply that cancels pending sends, and handle an opt-out.
- **AI and memory:** outgoing text is proofread with a visible diff; a reply produces an intent, up to three suggested replies and a contact suggestion; accepting a suggestion updates stage, follow-up and contact in one click.
- **Sales:** a replied lead becomes a deal, moves to won with its plan value, and appears in the funnel attributed to its campaign variant.
- **Integrations:** a signed webhook reaches a local receiver, a website lead creates a company with a task, and a call memo becomes a structured note.

`scripts/verify.ps1` runs the automated part of this list.

## 16. Product memory

`knowledge/` holds what the assistant may say about the product, as Markdown with YAML frontmatter (kind, title, source_url, verified_on, priority, tags; see `knowledge/README.md`). It is imported into `memory_documents` on first start and by «إعادة تحميل الذاكرة».

- Kinds `product` and `faq` are the only source of product facts. The prompt forbids a price, limit, date or promise that is not written there, and `ai/validation.py` checks every draft against it.
- Each document carries a `verified_on` date; the UI flags the ones due for re-verification.
- Say clearly what the product does **not** do. A documented "no" keeps the assistant from promising it.
- The files in this repository describe the fictional product معمار. Every plan, price and limit in them is invented.

## 17. Assumptions

1. Outreach uses a dedicated WhatsApp Business number, warmed up gradually (section 11).
2. LAN access is off by default. Turning it on serves the UI to other computers on a private network.
3. One model alias (`crm-assistant`) is loaded at a time; a second name would hold a second copy in VRAM.
4. E-mail needs SMTP credentials entered in the settings; without them the UI offers `mailto:` drafts.
5. The first send of a campaign is at the start of its window (or of the business day) plus a jitter of at most `min_gap`; the others are spread from there. «أرسل التالي الآن» sends the next one at once.
