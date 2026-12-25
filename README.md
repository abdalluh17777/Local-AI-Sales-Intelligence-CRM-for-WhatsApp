<div align="center">

<img src="web/public/icons/icon-192.png" width="88" alt="">

# Local AI Sales Intelligence CRM for WhatsApp

**An Arabic-first sales CRM whose AI assistant runs entirely on your own GPU.**

Companies, deals, campaigns and one shared inbox. Customer conversations never leave the PC.

[العربية](README.ar.md) · [Quick start](#quick-start) · [Architecture](#architecture) · [Documentation](#documentation)

![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-FTS5-003B57?logo=sqlite&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-136b4e)

</div>

![Inbox: a WhatsApp conversation with the assistant's reading of the reply, suggested answers and record updates](docs/screenshots/inbox.png)

AI Sales CRM, as the interface calls it, is built for small sales teams that sell over WhatsApp. It plans first-contact
campaigns at a careful pace, gathers every reply in one inbox, and uses a local language model to read replies and draft
answers. The assistant proposes and a person decides: it never sends a reply or changes a record by itself.

> Every company, person, number and price in this repository and its screenshots is fictional.

## Features

<table>
<tr>
<td width="50%"><img src="docs/screenshots/today.png" alt="Today screen"><br><b>Today.</b> Replies waiting, follow-ups due, overdue tasks and new leads, all usable from the keyboard.</td>
<td width="50%"><img src="docs/screenshots/deals.png" alt="Deals board"><br><b>Deals.</b> A Kanban pipeline with weighted forecast, quotes as Arabic PDF, and won and lost reasons.</td>
</tr>
<tr>
<td><img src="docs/screenshots/campaign.png" alt="Campaign monitor"><br><b>Campaigns.</b> Audience, template, planned timeline, review of every message, live monitor and results per variant.</td>
<td><img src="docs/screenshots/template.png" alt="Template editor"><br><b>Templates.</b> Variables, conditions and wording variants, previewed on a real record before sending.</td>
</tr>
<tr>
<td><img src="docs/screenshots/company.png" alt="Company page"><br><b>Companies.</b> Research, contacts, conversations, timeline, files and change history on one page.</td>
<td><img src="docs/screenshots/reports.png" alt="Reports"><br><b>Reports.</b> Funnel, reply heatmap, response times, team activity and forecast, each exportable to CSV.</td>
</tr>
<tr>
<td><img src="docs/screenshots/sending.png" alt="Sending policy settings"><br><b>Sending policy.</b> Warm-up stages, daily caps, gaps, business hours, and a kill switch.</td>
<td><img src="docs/screenshots/inbox-dark.png" alt="Inbox in the dark theme"><br><b>Light and dark themes.</b> Right-to-left throughout, installable as a PWA.</td>
</tr>
</table>

<p align="center">
<img src="docs/screenshots/mobile-today.png" width="260" alt="Today screen on a phone">
&nbsp;&nbsp;
<img src="docs/screenshots/mobile-inbox.png" width="260" alt="Conversation on a phone">
</p>

Also included: Excel import with duplicate detection and merge, tasks with a week calendar and ICS export, follow-up
sequences that stop on any reply, shifts with handover notes, voice-note transcription, e-mail drafts and sending, scoped
API tokens, signed webhooks, website lead intake, an audit log, and nightly verified backups.

## Quick start

The demo runs the whole CRM with fictional data and a simulated WhatsApp driver. It needs no phone and no GPU. You need
Windows 10 or 11, [Git](https://git-scm.com/), [uv](https://docs.astral.sh/uv/) and [Node.js 24](https://nodejs.org/).

```powershell
git clone https://github.com/abdalluh17777/Local-AI-Sales-Intelligence-CRM-for-WhatsApp.git
cd Local-AI-Sales-Intelligence-CRM-for-WhatsApp
cd api;        uv sync
cd ..\gateway; npm ci; npm run build
cd ..\web;     npm ci; npm run build
cd ..
powershell -ExecutionPolicy Bypass -File scripts\demo.ps1
```

Open `http://127.0.0.1:8830` and sign in with `admin@salesai.example` and `Demo#2026`. To receive simulated replies,
connect the number under Settings › WhatsApp, then message a contact whose number ends in 1, 2, 3 or 4. AI features stay
off until a model is installed.

### Full installation

An NVIDIA GPU is required for the AI features (developed on 16 GB of VRAM), plus about 10 GB of disk space. Everything
else works without one. The setup script downloads its own Python, Node, Ollama and models into the project folder and
installs nothing outside it.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1     # tools and models
powershell -ExecutionPolicy Bypass -File scripts\update.ps1    # dependencies, builds, database
.\START_CRM.bat
```

The first visit to `http://127.0.0.1:8820` creates the admin account. Before using the CRM for your own product, replace the
files in [`knowledge/`](knowledge/README.md): they are the only product facts the assistant may state.

## Architecture

```mermaid
flowchart LR
    UI["Web app<br/>React 19, RTL"] <-->|"REST + WebSocket"| API
    subgraph PC["One PC"]
        API["API<br/>FastAPI, one process"]
        DB[("SQLite<br/>WAL + FTS5")]
        GW["WhatsApp gateway<br/>Node 24, Baileys"]
        LLM["Ollama<br/>local LLM, GPU only"]
        STT["faster-whisper<br/>GPU only"]
        API --- DB
        API <-->|"HTTP + signed webhooks"| GW
        API --> LLM
        API --> STT
    end
    GW <--> WA(["WhatsApp"])
```

The API owns all business logic: records, campaign scheduling, AI jobs and backups. The gateway only translates between
HTTP and the WhatsApp protocol, so a protocol change cannot break the CRM. If the API is down, incoming events wait in
the gateway's outbox on disk.

| Layer | Built with |
|---|---|
| API | Python 3.12, FastAPI, SQLAlchemy 2, Alembic, SQLite with FTS5 |
| Web | React 19, TypeScript, Vite, Tailwind CSS v4, Radix UI, TanStack Query and Table, Recharts |
| Gateway | Node 24, TypeScript, Fastify, Baileys |
| AI | Ollama with JSON-schema output (`qwen3.5:9b`), faster-whisper `large-v3-turbo` |
| Tests | pytest, vitest, Playwright |

## Engineering notes

**The assistant is checked, not trusted.** Each AI job returns JSON that must match a schema. Code then checks the text: a
price or number missing from the knowledge base, an unsupported claim, an invented name or a damaged template variable is
flagged, and serious flags keep the draft from being offered at all.

**Campaigns are predictable and safe to interrupt.** The scheduler is deterministic for a given seed, so the timeline shown
for approval is the one that runs. Send state lives in the database. A message whose delivery is uncertain after a crash is
never re-sent blindly.

**Opt-out comes first.** Clear requests to stop, including Arabic negations and conjugations, block the number at once and
cancel anything pending. Ambiguous ones pause sending until a person decides. A labelled corpus of replies guards the rules.

**Search understands Arabic spelling.** Alef, ya and ta marbuta variants, diacritics, the definite article and Arabic digits
are normalised for search, while duplicate detection keeps a stricter key.

**The API contract is shared.** TypeScript types are generated from the OpenAPI document, so a breaking API change fails the
web type check.

## Tests

More than 960 API tests, 58 gateway tests and 188 browser tests run without a phone, a GPU or an internet connection, using
a fake WhatsApp driver and a fake model server.

```powershell
cd api;        uv run pytest -q; uv run ruff check .
cd ..\gateway; npm test; npm run typecheck
cd ..\web;     npm run typecheck; npm run lint; npx playwright install chromium; npm run test:e2e
```

`scripts\verify.ps1` runs all of them, then an end-to-end scenario against a temporary database. It uses the tools that
`setup.ps1` installs.

## Project layout

```
api/         FastAPI application, migrations and tests
gateway/     WhatsApp gateway
web/         React application and browser tests
knowledge/   Product facts, tone and playbooks the assistant reads (fictional)
models/      Model definition for Ollama
scripts/     Setup, start, stop, demo, backup, health check, verification
docs/        Specification, design system, decision records, QA checklist
```

## Documentation

| Document | What it covers |
|---|---|
| [Specification](docs/SPEC.md) | Data model, campaign engine, AI layer, defaults |
| [Design system](docs/DESIGN.md) | RTL layout, tokens, components, keyboard map |
| [ADR-001](docs/ADR-001-stack.md), [ADR-002](docs/ADR-002-ops.md) | Why this stack, and how it is operated |
| [API](api/README.md), [Gateway](gateway/README.md), [Web](web/README.md) | Developer reference for each part |
| [Operations guide (Arabic)](docs/OPERATIONS.ar.md) | Installation, daily use, backup, troubleshooting |
| [QA checklist](docs/QA.md) | Automated and manual checks |

## Responsible use

The gateway uses an unofficial WhatsApp client library. This project is not affiliated with or endorsed by WhatsApp or Meta,
and WhatsApp may restrict numbers that send automated messages. Use a dedicated number, contact only people you have a
lawful reason to contact, and follow the anti-spam and data-protection rules that apply to you.

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and report vulnerabilities as described in
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The bundled fonts, IBM Plex Sans Arabic and Noto Sans Arabic, are licensed under the
[SIL Open Font License 1.1](web/public/fonts/LICENSE.txt).
