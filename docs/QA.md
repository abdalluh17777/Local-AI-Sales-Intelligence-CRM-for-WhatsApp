# QA checklist

Automated checks come first; the manual list covers what they cannot: a real phone, a real GPU, a real mailbox.

## Automated: `scripts\verify.ps1`

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1
```

| Part | What runs | Pass when |
|---|---|---|
| api | `uv run pytest -q`, `uv run ruff check .` | every test passes and ruff is clean |
| gateway | `npm test`, `npm run typecheck`, `npm run build` | all green |
| web | `npm run gen:api`, `typecheck`, `lint`, `build`, `test:e2e` | all green, zero lint warnings |
| stack | `api\tests\acceptance\run.py` (skip with `-NoStack`) | every row is PASS; SKIP means the model or Whisper is missing (`-RequireAi` turns that into FAIL) |

The acceptance run works on a temporary copy of the database, on free ports and with the fake WhatsApp driver. It walks
from login to reports: account linking, a campaign from plan to reply, AI suggestions, opt-out, a sequence, a website
lead, a signed webhook, and backup and restore. Logs are in `cache\verify\*.log`; exit code 1 means a failure.

A misclassified opt-out reply belongs in `api/tests/fixtures/optout_corpus.tsv`, which `test_misc_regressions.py` runs.

## Installation and operations

- [ ] `setup.ps1` finishes with no FAILED step, and `doctor.ps1` reports every item as ok
- [ ] `START_CRM.bat` starts everything; a second run reuses what is running
- [ ] Killing the API process brings it back within seconds, and `supervisor.log` records it
- [ ] `STOP_CRM.bat` frees ports 8820 and 8821 and the GPU memory
- [ ] `gateway\auth` › Properties › Security lists only the current user and SYSTEM
- [ ] A backup taken while the CRM runs can be restored after `stop.ps1`
- [ ] LAN access on, then restart: another PC on the private network opens the CRM

## CRM

- [ ] First run on an empty database opens the setup screen and creates the admin
- [ ] Import an Excel file: sheet, header row and mapping are detected; duplicates ask for a decision
- [ ] Global search and `Ctrl+K` find a company, a contact and a message, with Arabic spelling variants
- [ ] Merging two companies moves contacts, deals, tasks, notes, files and tags
- [ ] A call logged with a next follow-up appears on the timeline and creates a task
- [ ] A quote PDF renders Arabic correctly, and VAT-inclusive and VAT-exclusive totals are right
- [ ] Shift start, handover note and shift summary reach the next operator

## WhatsApp and campaigns (dedicated test number)

- [ ] Link by QR and by pairing code; log out and link again
- [ ] Bulk number check marks each channel as on WhatsApp or not
- [ ] The planner keeps every send inside business hours, respects the gap and the daily cap, and rejects a window that is too small
- [ ] Red recipients cannot be approved; an inline edit re-runs the checks
- [ ] Receipts move from sent to delivered to read; a reply cancels that person's pending sends
- [ ] «توقف» blocks the number permanently; an ambiguous message is held for review
- [ ] Disconnecting the phone pauses the running campaign and raises a notification
- [ ] A voice note is transcribed and searchable

## AI (GPU)

- [ ] The model is 100 % on the GPU after start; the dot turns red when Ollama stops, and the CRM keeps working
- [ ] An inbound reply gets an intent, suggested replies and record updates; nothing is applied or sent before a click
- [ ] A question the knowledge base does not answer gets "not published", not an invented fact
- [ ] Proofreading shows a diff and leaves `{{ variables }}` untouched

## Interface

- [ ] Light, dark and system themes, with no flash of the wrong theme on load
- [ ] At 390 px the menu becomes a drawer and nothing scrolls sideways
- [ ] Keyboard only: Today (`J` `K` `A` `S` `Z` `Enter`), Inbox and the command palette
- [ ] The PWA installs and opens in its own window

## Integrations

- [ ] SMTP test message arrives; a sent e-mail appears on the timeline
- [ ] An intake token creates a lead and can do nothing else; a revoked token returns 401
- [ ] A webhook test delivery passes the signature check
