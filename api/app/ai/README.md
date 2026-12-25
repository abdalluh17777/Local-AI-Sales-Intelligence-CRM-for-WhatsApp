# `app.ai`: AI layer and team memory (SPEC sections 8 and 16)

Imported automatically at app creation. Everything runs on the shared Ollama server (`CRM_OLLAMA_URL`, model from
the `ai` setting, default `CRM_MODEL` = `crm-assistant`), GPU only. The model **proposes**; a person accepts. Nothing in
this package sends a WhatsApp message.

## Layout

| Path | What |
|---|---|
| `llm.py` | Ollama client: `LLM(base_url, model, keep_alive="1h")` with `stream_chat`, `json_chat` / `json_chat_ex` (`format` = JSON schema), `load()` (Ollama's load call), `status()`; errors are `ModelError` (`model_unavailable`, 503, Arabic message) and `ModelOutputError` (`model_invalid_output`, 502) |
| `runtime.py` | the `ai` setting read at call time, `get_llm()`, the cached model status (`StatusCache`), `AUTO_HOOKS` switch |
| `keeper.py` | the model keeper: loads the model on the GPU at startup and keeps it loaded (below); `model_status()` and the `/health` component `ollama` |
| `memory.py` | `knowledge\` importer, versioned documents, company notes (`build_bundle` re-exported) |
| `bundler.py` | the memory bundle (rules below) |
| `validation.py` | JSON-schema subset validator, placeholder / Arabic / forbidden-phrase / link / citation / number checks |
| `jobs/` | `runner.py` (`run_job`), `base.py`, one module per job |
| `prompts/<job>.md` | job instructions with a `version:` header; `_system.md` holds the shared rules |
| `schemas/<job>.json` | output schema per job (lengths are checked after generation, not sent to Ollama) |
| `suggestions.py` | list / accept (apply) / reject |
| `hooks.py` | hooks for `app.wa.hooks` |
| `deps.py` | lock-free session + user for routes that wait on the model |
| `routers/ai.py`, `routers/memory.py` | endpoints |

## Model calls

* Options: only `temperature` (`ai.temperature_structured` 0.2 for proofread/triage/extract/summaries/answers,
  `ai.temperature_drafts` 0.7 for hooks, openings and variants). `num_ctx` is never sent (Modelfile default 16384,
  no runner reload). `think` is false, except `reply_triage` when `ai.think_on_triage` is true.
* Residency: every request carries `keep_alive: "1h"` (`llm.KEEP_ALIVE`) while `ai.keep_loaded` is on (default);
  it wins over the shared server's `OLLAMA_KEEP_ALIVE` (30m) for this model without changing the server. Off, no
  `keep_alive` is sent and the server default applies.
* `ai.enabled = false` -> job routes answer 409 `ai_disabled`, hooks do nothing.
* Every call: system = `[job:<kind> v<n>]` + `prompts/_system.md` + memory bundle; user = job prompt + inputs in
  `<<<TAG ... TAG>>>` fences. The JSON schema goes in `format` (without `maxLength`, so a grammar never cuts a
  sentence).
* Request cap: the bundle (thread included) is budgeted to ~6k tokens, and the whole request (system
  rules + memory + job prompt + inputs) is capped at `runner.REQUEST_TOKEN_CAP` = 12 000 estimated tokens: over it,
  the oldest thread lines are dropped first (from the bundle and the THREAD fence; the newest line always stays).
  `num_ctx` is never sent, so without this Ollama would cut the start of the prompt -- the guardrails.
* Validation: not JSON or not matching the schema -> one retry (with the schema errors); then the job's checks run
  and may ask for one retry (placeholders lost in proofread/variants, dialect left by the proofreader, uncited
  objection answer, internal information in a customer-facing text). At most 2 calls.
* Flags (kept on each item and in `ai_jobs.output_json.flags`): `too_long`, `forbidden:<phrase>` (parsed from the
  style memory), `link` (first messages), `not_arabic`, `unsupported_number:<n>` (a number > 10 that is not in the
  bundle or the inputs), `uncited`, `no_identity`, `no_opt_out_hint`, `placeholders_lost`, `question` (hooks),
  `opt_out` (triage), `internal_leak` (a customer-facing text contains a distinctive word of a «داخلي» research value
  that appears nowhere else the model read), `dialect:<word>` (proofread: a Gulf dialect word survived).
  `link` is raised for first messages only: openings, hooks, opening e-mails and template variants, and triage replies / objection answers in a conversation without an earlier outbound message.
* **Offer policy** (`policy.py`, mirrored in `web/src/features/shared-wa/aiPolicy.ts`):
  one rule for every job that writes a customer-facing text (`reply_triage` replies, `opening_drafts`,
  `hook_sentence`, `objection_answer`, `email_draft`, `template_variants`). Each item gets `offerable` and
  `needs_edit`. **Hard** flags (`forbidden:*`, `placeholders_lost`, `internal_leak`, `unsupported_claim`, `link`, `empty`)
  -> the item is not stored as a suggestion; the job output (HTTP answer and `ai_jobs.output_json.result`) keeps
  it and lists `rejected_by_policy: [{index, label|style, flags}]`. **Soft** flags (`too_long`, `uncited`,
  `no_identity`, `no_opt_out_hint`, `not_arabic`, `question`, `dialect:*`, `unsupported_number:*`) -> stored with
  `needs_edit: true`; `POST /api/ai/suggestions/{id}/accept` of a `reply`/`opening`/`variant`/`email` suggestion
  answers 409 `edit_required` unless `final_text` differs from the suggested text (decision `edited`), and 409
  `not_offerable` for an older row with a hard flag; `POST /api/email/send` with such a `suggestion_id` checks the
  same before sending. Other flags (`opt_out`, `ungrounded_entity`) describe the analysis and gate nothing.
  Proofread is the exception: its text is the author's own (the original comes back when placeholders were lost).
* `internal_leak` disqualifies: a hook sentence is not used (`None`, the campaign renders without it); flagged
  opening drafts, triage replies and objection answers are not offered as suggestions (the job output keeps them,
  flagged). Customer-facing jobs (`opening_drafts`, `hook_sentence`, `objection_answer`) do not even receive the
  «داخلي» lines; `reply_triage` keeps them for its analysis (summary, intent, updates) and its replies are checked.
* Proofread never returns a text with broken placeholders: after a failed retry the original text comes back with
  `placeholders_lost`, `rejected_text` and `lost_placeholders`.
* Prompts v2: `_system` v2 and `proofread` v2 spell out MSA in a Saudi business register (dialect such as
  «حبيت»، «ابغى»، «وش»، «اللي» is rewritten; courtesy formulas such as «حياك الله» stay) and that placeholders are
  copied verbatim; proofread `tone_flags` is `[]` when there is nothing to report.
* Phase 4 (prompts `_system` v3, `reply_triage` v3, `proofread` v3, new `email_draft` v1):
  * `unsupported_claim`: a customer-facing sentence (opening drafts, triage replies, objection answers, e-mail
    drafts) with a word of the `ai.claim_words` setting (default «معتمد، معتمدة، مرخص، الهيئة، ضمان، مجاني، مجانًا،
    خصم، شهادة، ISO، متوافق مع، مسجل لدى») must be backed by a sentence of what the model read (`Bundle.claim_texts`:
    knowledge, company, contact, earlier campaign messages; negated memory sentences and «لا تقل» lines never
    count; «معتمدة من الهيئة» needs «معتمد» and «الهيئة» in the same sentence). One retry with a correction
    (`jobs.base.claim_retry`), then the item is flagged (`claims[]`) and not offered as a suggestion.
  * `ungrounded_entity` (triage): names / phones / e-mails in `entities` and `new_contact` that the thread (or the
    CUSTOMER line) does not contain are dropped; a summary that introduces a titled name is flagged; details in
    `output.ungrounded`. Suggestion payloads carry `interest_score`.
  * Proofread `changes` is rebuilt from the word diff when the model lists fewer edits than really happened
    (`changes_source: computed`).
  * The thread line of a WhatsApp voice note is its transcript («[رسالة صوتية، نصها:] …», `bundler.message_text`).

### `ai_jobs` row (no new columns)
`kind`, `prompt_version` (`<job>@<n>/s<system n>`, e.g. `reply_triage@2/s2`), `model`, `status`
(`done|failed`), `latency_ms`, `tokens_in/out` (Ollama `prompt_eval_count`/`eval_count`, summed over attempts),
`input_ref_json = {refs, inputs, bundle: {tokens, budget, wanted_tags, manifest, dropped}, day, user_id,
temperature, think, language, request: {tokens_est, cap, trimmed_messages, over_cap, prompt_eval_count,
estimate_ratio, context_overflow?}}` (the model's own count of the first request next to our estimate; a count at
`num_ctx` sets `context_overflow` and logs a warning), `output_json = {result, flags, attempts, warnings, invalid}`,
`error`.

## Jobs

| Job | Endpoint | Output (schema) | Suggestions |
|---|---|---|---|
| `proofread` | `POST /api/ai/proofread {text, placeholders?, purpose?}` | corrected_text, changes[{from,to,reason}], tone_flags[], structure_ok (+ diff, flags) | 1 `proofread` |
| `hook_sentence` | `POST /api/ai/hook {company_id, contact_id?}` | sentence (≤ 200), cited_field | 1 `opening` (`type: hook`) |
| `opening_drafts` | `POST /api/ai/opening-drafts {company_id, contact_id?, referrer_name?}` | drafts[3]{style: مباشرة / مبنية على المشروع / مبنية على مشكلة التسليمات, text ≤ 450, cited_field, cited_fact} | 3 `opening` |
| `reply_triage` | `POST /api/ai/triage {conversation_id}` and the inbound hook | intent (11-value enum), interest_score, entities{names, roles, phones, emails, dates, projects, objections}, summary, suggested_replies[3]{label, text ≤ 600}, suggested_updates{lifecycle_stage, deal_stage_hint, next_followup_days, tasks[], new_contact, opt_out}, needs_attention | 3 `reply`, 1 `update`, 1 `contact` (when someone new was named) |
| `contact_extract` | `POST /api/ai/extract-contacts {text, company_id?}` | contacts[{name, role, phones, emails, confidence}] (+ e164, existing owners) | 1 `contact` each |
| `thread_summary` | `POST /api/ai/thread-summary {conversation_id}` | summary, open_questions, next_step; stored in `conversations.ai_summary` | 1 `summary` |
| `template_variants` | `POST /api/ai/template-variants {template_id? \| body, purpose?}` | variants[3]{label A/B/C, body, note} | 3 `variant` |
| `objection_answer` | `POST /api/ai/objection {question, conversation_id?, company_id?}`, `POST /api/memory/ask` | answer ≤ 600, cited_facts[] (each checked against the bundle), needs_team | 1 `reply` |
| `shift_summary` | `POST /api/ai/shift-summary {shift_id}` (own shift, or admin) | done[], pending[], risks[], handover_text; stored in `shifts.ai_summary_json` | — |
| `daily_digest` | `GET /api/ai/digest[?refresh=true]` | digest_md; cached per user and Riyadh day in `ai_jobs` | — |
| `call_note_structure` | `POST /api/ai/call-notes {transcript, company_id?, contact_id?}`; `POST /api/voice/memo` (Whisper transcript) | interaction{outcome, next_action, contacts[]}, summary | 1 `summary`, `contact` per person with a phone/e-mail; the voice memo makes one `call_note` instead |
| `email_draft` | `POST /api/email/draft {company_id, contact_id?, purpose, instructions?}` | subject, body_text, body_markdown (HTML stripped), cited_fact | 1 `email` |

Responses: `{job, output, flags, suggestions}`. Errors: 404 for unknown company/conversation/template/shift, 409
`no_inbound` / `empty_thread` / `ai_disabled`, 503 `model_unavailable`, 502 `model_invalid_output`. A failed job is
still recorded (`status=failed`).

Other routes: `GET /api/ai/status` (settings, cached Ollama status with GPU share, Arabic warning and the keeper's
fields, `keeper` = `KeeperOut` {running, keep_loaded, loading, model, warmed_at, last_ping_at, load_seconds, error,
error_ar, keep_alive, ping_seconds}, prompt versions, p50/p95 per job), `GET /api/ai/jobs?kind=&limit=` and `GET /api/ai/jobs/{id}` (admin; `stats` per kind).

## Suggestions

`GET /api/ai/suggestions?conversation_id=&company_id=&contact_id=&job_id=&status=pending&kind=`,
`GET /api/ai/suggestions/{id}`, `POST /api/ai/suggestions/{id}/accept {final_text?, apply?}`,
`POST /api/ai/suggestions/{id}/reject {reason?}`.

* Accept records `decision = accepted | edited` (edited when `final_text` differs from the suggested text),
  `final_text`, `decided_by/at`, an audit row and the WS event `ai.suggestion.decided`; 409 `already_decided`.
* `reply`/`opening`/`proofread`/`variant`/`summary`: nothing is applied and **nothing is sent** — the inbox sends
  `final_text` through the WhatsApp package.
* `update`: `apply` omitted = everything suggested; otherwise only the keys given. `lifecycle_stage` (true or a
  stage) -> company stage through the companies service; `next_followup_days` (true or a number) -> a `followup`
  task assigned to the actor, due now + days; `tasks: true` -> the suggested tasks; `new_contact: true` -> the
  contact (below); `opt_out: true` -> `contacts.opt_out` (consent + blocklist of every channel) + the
  conversation's number/JID on the blocklist + conversation `opted_out`. An `ai_suggestion_applied` activity row
  is written. Accepting an update with a new contact also closes the sibling `contact` card of the same triage.
* `contact`: channels are normalised by `contacts.parse_channel` (Saudi E.164, 920/landlines never mobile). If a
  channel already exists, nothing is created: the suggestion attaches to that contact (new channels are added
  to it) and the response says so («مسجل مسبقًا…»).
* `call_note` (from `POST /api/voice/memo`): `apply.activity` (default true) logs a `call` activity with the
  transcript (lead -> contacted), `apply.tasks` a follow-up task for `next_action` (due in `next_followup_days`,
  default 1), `apply.new_contact` the named contacts with a phone or e-mail.
* `email`: a text kind; `POST /api/email/send {…, suggestion_id}` decides it (`accepted`/`edited`).

## Memory

* Seed: every `knowledge\**\*.md` with YAML frontmatter (`README.md` has none and is skipped) is imported at
  startup when `memory_documents` is empty. `POST /api/memory/reload` (admin): new file -> v1; changed file (hash
  differs from the file the newest version came from) -> new active version, older inactive; unchanged ->
  untouched (a team edit of a seed document survives); removed -> all versions inactive; back unchanged ->
  re-activated. Report: `{files, created, updated, reactivated, unchanged, deactivated, skipped, errors}`.
* Metadata: `key` (stable id across versions: the relative path for seed files, `doc/<id>`,
  `company/<company>/<id>`), `priority`, `tags`, `origin`, `path` and `file_sha256` live in
  `memory_documents.meta_json` (migration 0002 moved them out of the old first line `<!-- crm-meta: {...} -->` of
  `body_md`; that form is still read and stripped). The API returns them as fields, plus `company_name`.
* CRUD: `GET /api/memory?kind=&company_id=&q=&include_inactive=` (newest version per document),
  `GET /api/memory/{id}` (+ `versions`), `POST /api/memory`, `PATCH /api/memory/{id}` (= new version; patching an
  old version restores it as the newest), `DELETE /api/memory/{id}` (admin; all versions inactive),
  `GET|POST /api/companies/{id}/memory` (company notes), `GET /api/memory/bundle?job=&company_id=&contact_id=&
  conversation_id=&question=&intent=&budget=` (what the model would read), `POST /api/memory/ask`.

## Bundler (`bundler.build_bundle(session, job_kind, *, company, contact, conversation, question, intent, budget_tokens=6000)`)

Order: style -> product/faq/objection/playbook -> company (research highlights: المشروع/الحالة المختصرة, دليل
النشاط/المشروع الحديث, حالة/نوع المشروع, المدينة, فئة الجهة المدققة, التصنيف المدقق, سبب التصنيف المدقق,
المخاطر/النواقص, الإجراء البيعي المقترح — the last five marked «داخلي: لا يُذكر للعميل» — + company notes + the
previous thread summary) -> contact -> campaign messages already sent to the contact (3) -> last 10 messages
(30 for thread_summary; triage and summaries put the thread in the user prompt instead). The «داخلي» lines (and
fit score, targeting decision, CRM stage, notes summary) are **left out** for `opening_drafts`, `hook_sentence` and
`objection_answer` (`Profile.internal_fields = False`); `reply_triage`, summaries and digests keep them. For
customer-facing profiles the bundle also carries `internal_tokens` (distinctive stems of the internal values that
appear nowhere else the model read) for the `internal_leak` post-check.

* Documents split by `##`; FAQ/objection sections use their `<!-- tags -->`, other sections inherit the
  document tags and get derived tags from their own words (an Arabic keyword map: سعر -> pricing, إيجار -> ejar...).
* Priority 1 always; 2-3 when curated tags match the job/intent/question or the section's words match the
  question/thread; 4-5 only on an explicit match with the question/thread/intent.
* Per job: proofread reads style only (forbidden, tone, skeletons); `examples.md` only for opening_drafts,
  template_variants, hook_sentence; the call script only for call_note_structure or objection_answer about a call;
  the pricing document is protected for reply_triage, objection_answer, opening_drafts; template_variants reads
  priority-1 product documents only; summaries/digest read no product memory.
* Budget: tokens = characters / 3.2; over budget the lowest-ranked unprotected blocks go first (rank = priority,
  then relevance); a preamble whose sections all went is dropped too; the forbidden list is never dropped or cut.
* Returns `Bundle(text, messages_text, tokens, manifest, dropped, wanted_tags, style_bodies, company_fields,
  language, evidence, internal_tokens, message_lines)`; `manifest`/`dropped` are stored with the job. Citations and
  numbers are checked against everything read except the fictional style examples. `drop_oldest_message()` is what
  the runner's request cap uses.

## Hooks (`app.wa.hooks`, registered at startup; missing package = logged, nothing registered)

* `triage_inbound(session, conversation, message)`: inbound customer messages only, once per message id. Returns
  at once; a background task waits for the caller's write lock to be released (its rows committed), debounces
  4 s per conversation, then runs `reply_triage` with its own sessions: suggestions, `ai_intent_latest`, WS
  `ai.suggestion` (`{conversation_id, job_id, intent, needs_attention, suggestion_ids}`) and the notification
  «اقتراحات جاهزة» (to the assigned user, else every active user) linking to `/inbox/<conversation_id>`.
  `opt_out` is only flagged (the webhook path blocklists unambiguous opt-outs and holds suspected ones; accepting the `update`
  suggestion's `opt_out` confirms it with the full webhook effects). A pending suspected opt-out
  (`ai_intent_latest = suspected_opt_out`) is not overwritten by the triage intent. Skipped when `ai.enabled` is
  false or the conversation is opted out.
* `hook_sentence_detail(session, company, contact, context)` (the registered writer; `write_hook_sentence` returns
  only its sentence): cached per (company, contact, Riyadh day) in memory and in `ai_jobs`; returns `{sentence,
  job_id, flags, dropped, drop_flags}`, or `None` on any error; never raises; its `ai_jobs` row is written after
  the caller's transaction (no suggestion row). A hook goes into a first message nobody rewrote, so it is
  follows the shared policy's rule for text used without an edit (`policy.usable_unedited` / `blocking_unedited`): every hard and every soft flag (`uncited`,
  `unsupported_number:*`, `too_long`, `question`…) drops it (`sentence = None`, `dropped = True`); the campaign then
  renders without the sentence and the recipient turns yellow with `ai_hook_dropped` (see
  `app/campaigns/README.md`). `tests/test_ai_policy.py` checks every flag against every job and the hook.
* `proofread_text(session, text, placeholders)`: `{corrected_text, changes, tone_flags, structure_ok, flags,
  job_id}` or `None`.
* `AUTO_HOOKS` (in `runtime`): `None` = active except while pytest runs (other packages' tests never reach the
  GPU); this package's tests set it to `True`.

## Health

`/health` component `ollama`: `{status: ok|degraded|error|unreachable|checking, ollama, model, installed, loaded,
loading, keep_loaded, enabled?, gpu_percent, vram_gb, warmed_at, last_ping_at, load_error?, message_ar,
warning_ar?}`; cached 15 s, refreshed in the background, answers within the 1.5 s budget. `degraded` = loaded
partly on the CPU (GPU-only policy warning). The launcher (`scripts\start.ps1`) and `scripts\doctor.ps1` read it.

## Model keeper (`keeper.py`)

The model is loaded on the GPU when the API starts and stays loaded while the CRM runs:

* startup hook: a background task (`ModelKeeper`), never awaited by startup. When `ai.enabled` and `ai.keep_loaded`
  (default true) are on it sends Ollama's load call `POST /api/generate {"model", "prompt": "", "keep_alive": "1h",
  "stream": false}` (`LLM.load`); with `num_gpu 999` a GPU without room fails loudly (`gpu_memory`) -> `status:
  error`, `load_error`, `message_ar` «تعذر التحميل: …»; never a CPU fallback.
* every `WATCH_SECONDS` (15 s) it re-reads the `ai` setting and `/api/ps` (refreshing the status cache, so `/health`
  never polls Ollama itself); every `PING_SECONDS` (600 s) it repeats the load call as a keep-alive; a model unloaded
  meanwhile is loaded again at the next check (`warmed_at` = last cold load, `last_ping_at` = last call).
* `message_ar`: «جارٍ تحميل النموذج على كرت الشاشة…» (`loading`), «النموذج محمّل على كرت الشاشة (100 %)», «تعذر
  التحميل: …». `ai.enabled`/`ai.keep_loaded` false -> no pings; the model unloads when its keep-alive runs out (no
  forced unload: another app may be using it). After the CRM stops the GPU is free within an hour.
* failures (Ollama down, model missing, GPU full): retry after 5 s doubling to 60 s, one warning per outage.
* shutdown hook: `_stopping` flag + cancel + bounded wait (on Windows a cancelled socket call can surface as an I/O
  error that httpx maps to an HTTP error, so the loop must not rely on `CancelledError` reaching it).
* `ACTIVE = None` keeps it off under the test settings; `tests/test_model_keeper.py` turns it on against the fake Ollama.

## Tests

`tests/test_5_*.py` against `tests/fixtures/fake_ollama.py` (a threaded fake server that answers per job marker,
with invalid-JSON, dropped-placeholder, error and GPU-share switches, and the `/api/generate` load call with a
load delay); `tests/test_model_keeper.py` covers the keeper (warm-up, cadence, reload, settings, errors, backoff,
shutdown, `keep_alive` on every call).
