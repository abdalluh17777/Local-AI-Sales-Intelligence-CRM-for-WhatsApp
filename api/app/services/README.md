# Services: imports, deals, tasks, activities, backups

Deals, quotes, timeline, tasks, import/export, dedupe, backups and the Today screen. Same conventions as
`api\README.md` (AppError envelope, `{items,total,page,page_size}`, `RequestCtx`/`AdminCtx`, audit on every
write, `hub.publish_after_commit`, `fts.reindex_company`, `write_session()` only outside requests).

## Modules

| Area | Service | Router | Schemas |
|---|---|---|---|
| Pipelines, stages, products | `services/pipelines.py` | `routers/pipelines.py` | `schemas/deals.py` |
| Deals, board, forecast | `services/deals.py` | `routers/deals.py` | `schemas/deals.py` |
| Quotes (HTML/PDF) | `services/quotes.py` + `templates/quote.html` | `routers/quotes.py` | `schemas/deals.py` |
| Activities | `services/activities.py` | `routers/activities.py` | `schemas/timeline.py` |
| Notes | `services/notes.py` | `routers/notes.py` | `schemas/timeline.py` |
| Attachments | `services/attachments.py` | `routers/attachments.py` | `schemas/timeline.py` |
| Tasks, calendar, ICS, reminders | `services/tasks.py` | `routers/tasks.py` | `schemas/tasks.py` |
| Import wizard | `services/imports.py` | `routers/imports.py` | `schemas/imports.py` |
| Exports | `services/exports.py` | `routers/exports.py` | — |
| Duplicates, merge, bulk | `services/dedupe.py` | `routers/dedupe.py` | `schemas/imports.py` |
| Backups, restore, nightly | `services/backups.py` | `routers/backups.py` | `schemas/backups.py` |
| Today | `services/today.py` | `routers/today.py` | `schemas/tasks.py` |

## Endpoints

* `GET/POST /api/pipelines`, `GET/PATCH/DELETE /api/pipelines/{id}`, `POST /api/pipelines/{id}/stages`,
  `PATCH/DELETE /api/pipelines/{id}/stages/{stage_id}`, `POST /api/pipelines/{id}/stages/reorder` (writes: admin),
  `GET /api/products`
* `GET/POST /api/deals` (filters `company_id owner_user_id stage_id plan status=open|won|lost pipeline_id q`),
  `GET /api/deals/board?pipeline_id=`, `GET /api/deals/forecast?months=3`, `GET/PATCH/DELETE /api/deals/{id}`,
  `POST /api/deals/{id}/move {stage_id}`, `POST /api/deals/{id}/won`, `POST /api/deals/{id}/lost {lost_reason}`
* `GET/POST /api/quotes`, `GET/PATCH /api/quotes/{id}`, `POST /api/quotes/{id}/status`,
  `GET /api/quotes/{id}/html`, `POST /api/quotes/{id}/pdf` (503 `pdf_unavailable` without Chromium)
* `GET/POST /api/activities`, `GET/POST /api/notes`, `GET/PATCH/DELETE /api/notes/{id}`
* `GET /api/attachments?entity_type=&entity_id=`, `POST /api/attachments` (multipart), `GET/DELETE /api/attachments/{id}`,
  `GET /api/attachments/{id}/download`
* `GET/POST /api/tasks`, `GET/PATCH/DELETE /api/tasks/{id}`, `POST /api/tasks/{id}/complete|reopen|snooze|assign`,
  `GET /api/tasks/calendar?from=&to=`, `GET /api/tasks/calendar.ics`
* `POST /api/imports/upload`, `GET /api/imports`, `GET /api/imports/{id}`, `GET /api/imports/{id}/analysis`,
  `POST /api/imports/{id}/preview`, `POST /api/imports/{id}/commit` (any user for append-only commits; a
  commit that would update existing companies -- `update_and_append` strong duplicates or any «update»
  decision -- is admin-only: 403 `forbidden` before anything is written). The commit route is async: the
  pre-import backup runs **before** the database write lock is taken (webhooks, the dispatcher and other users
  keep working while it zips), then the import runs in one short write transaction.
* `GET /api/exports/companies.xlsx|companies.csv` (same filters as `GET /api/companies`, `columns=`, `research=1`),
  `GET /api/exports/contacts.xlsx`
* `GET /api/backups`, `POST /api/backups`, `GET /api/backups/{name}/download`,
  `POST /api/backups/{name}/restore {"confirm": "RESTORE"}` (admin)
* `GET /api/companies/duplicates`, `POST /api/companies/merge` (admin), `POST /api/companies/bulk`

### Backups and the WhatsApp session keys

The local zips in `data\backups` contain `gateway\auth` (the WhatsApp session keys) so a restore relinks the
number without a new QR. The **mirror copy** (`backup.mirror_path`, usually a shared or removable drive) is
written without `gateway/auth/*` unless the setting `backup.mirror_include_auth` is `true` (default `false`):
anyone holding those files can read and send as the number. The mirror's `backup-manifest.json` then says
`includes.gateway_auth = 0` and `mirror_excluded = ["gateway/auth"]`; restoring a mirror zip keeps the CRM data
and needs a new QR for WhatsApp.
* `GET /api/today` (inbox lanes: `GET /api/today/inbox`, owned by app.wa)

CLI: `python -m app.cli import-leads <xlsx> [--tag T] [--mode append|update_and_append|review]
[--no-audit-sheets]`, `python -m app.cli backup [--reason R]`, `python -m app.cli restore <zip>|--prepared [--force]`.

## Events, notifications, background work

* WS: `deal.created|updated|deleted|won|lost`, `quote.created|updated`, `activity.created`,
  `note.created|updated|deleted`, `attachment.created|deleted`, `task.created|updated|deleted`,
  `import.completed`, plus `company.updated` when a deal/activity changes the lifecycle.
* Notifications: `task.assigned`, `task.reminder`, `task.overdue`, `import.completed`, `backup.mirror_failed`.
* Startup (`plugins.on_startup`): default pipeline + product check (`services/pipelines.py`), the task reminder
  loop (every 60 s) and the nightly backup check (every 5 min). Both loops live in `app.state.background_tasks` and
  are cancelled on shutdown.
* `routers/dedupe.py` moves its routes in front of `GET /api/companies/{company_id}` at startup (modules load in
  alphabetical order, so `/duplicates` would otherwise be read as a company id). With FastAPI 0.142 the
  top-level routes are `_IncludedRouter` wrappers; the hook handles both layouts.

## Behaviour notes

* Deal value: annual price from `products` for basic/professional; trial = 3 x the monthly equivalent of
  `trial_base_plan` (basic by default, not stored); enterprise has no price. Probability follows the stage
  unless given. Creating an open deal moves a lead/contacted/qualified company to `opportunity`; won ->
  `customer`; lost -> `lost` only when the company has no other open or won deal.
* Products: `monthly_sar` is the monthly equivalent of the annual subscription (the site's wording);
  `limits_json` carries `billing: annual`, `monthly_label_ar`, `trial_month_sar` and the SPEC 16 limits. The
  startup check rewrites rows that differ.
* Logging a call/e-mail/meeting stamps `research_json.last_contact_at`/`last_contact_kind` and moves a `lead` to
  `contacted`; `payload_json.next_followup_at` also creates a `followup` task for the actor.
* Task reminders are idempotent through the `notifications` table (no JSON column on `tasks`): a reminder fires
  when no `task.reminder` notification with link `/tasks/<id>` exists created at/after `reminder_at` (same for
  `task.overdue` and `due_at`); snoozing moves the time forward and re-arms it.
* Import: duplicates are checked against the database before the import (rows of one file are not deduplicated
  against each other, only warned). Update mode never changes name, lifecycle, owner, tags or user contacts; the
  import tag and «الحملة الأولى» are applied to created companies only.
* Quote PDFs: Playwright Chromium (`PLAYWRIGHT_BROWSERS_PATH` = `cache\ms-playwright`); when the headless shell
  is missing the full Chromium build is used in new-headless mode.

## Schema gaps (stored in JSON columns; no migration added)

| Wanted | Where it lives |
|---|---|
| `companies.source_ref`, licence number | `research_json["source_ref"]`, `research_json["license_no"]` |
| `companies.last_contact_at` | `research_json["last_contact_at"]`, `["last_contact_kind"]` |
| first-campaign rank, merge links | `research_json["first_campaign_rank"]`, `["merged_into"]`, `["merged_from"]` |
| `contacts.source` | a column since migration 0002: `import`, `manual`, `website`, `whatsapp`, `ai_suggestion`, `voice_memo` |
| `quotes.notes`, `valid_until`, `issued_on` | `quotes.meta_json` since migration 0002 (older rows: `totals_json`, still read); the VAT flag stays in `totals_json` |
| `tasks` reminder/overdue "notified" flags | `notifications` rows (kind + link + created_at) |
| `imports.stored_file`, rejected/contact counts | `imports.mapping_json`; the file is `data\imports\<import_id>_<name>.xlsx` |
| `deals.trial_base_plan` | request-only (used to compute `value_sar`) |
| quote status `expired`, activity kinds `attachment_added`, `quote` | plain strings (columns are not enums) |
