# ADR-001: Stack, one local model, and a self-contained project folder

**Status:** accepted · **Context:** [SPEC](SPEC.md) sections 2, 3 and 13

## Context

AI Sales CRM is a local WhatsApp sales CRM for a small team: one operator at a time, on one Windows PC with one GPU
(developed on a 16 GB card). Customer conversations must not leave the PC, there is no server administrator, and the
whole installation has to be easy to move, back up and delete.

## Decision 1: stack

| Layer | Choice |
|---|---|
| Backend | Python 3.12, FastAPI, Uvicorn (single worker, asyncio), managed with `uv` |
| Database | SQLite in WAL mode with FTS5 (Arabic normalisation), SQLAlchemy 2, Alembic |
| Background work | In-process asyncio dispatcher over `scheduled_sends` (no broker) |
| WhatsApp | Separate gateway process: Node 24, TypeScript, Baileys, Fastify, file auth state |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS v4, Radix UI, TanStack Query and Table; built assets served by FastAPI |
| API client | Types generated from FastAPI's OpenAPI document with `openapi-typescript` |
| Realtime | WebSocket to the browser; signed HTTP webhook with a disk outbox from the gateway to the API |
| LLM | Ollama with a JSON schema for every structured job |
| Speech | faster-whisper `large-v3-turbo` on the GPU |
| PDF | Playwright Chromium, HTML to PDF (correct Arabic shaping) |
| Auth | Local accounts, argon2, `HttpOnly` session cookies, roles `admin` and `operator` |
| Tests | pytest, vitest, Playwright, plus a fake Ollama and a fake WhatsApp driver |

SPEC section 2 lists the rejected alternatives and the reasons. Fixed ports: API 8820, gateway 8821, Vite 5173,
Ollama 11434.

The gateway is a process of its own because the WhatsApp protocol library is the part most likely to break. It holds
no business logic, so it can be updated or restarted without touching the CRM.

## Decision 2: one model, on the GPU only

- One Ollama server on `127.0.0.1:11434` and one alias, `crm-assistant` (`models/Modelfile`: `qwen3.5:9b`,
  `num_gpu 999`, `num_ctx 16384`, no system prompt). The system prompt, temperature, output schema and `think` flag
  travel with each request, and `num_ctx` is never sent, so the runner is never reloaded.
- `num_gpu 999` makes loading fail loudly instead of spilling layers to the CPU. The top bar and the settings page
  turn red when the model is not fully in VRAM.
- `start-ollama.ps1` checks `/api/version` first. It reuses a running server and never starts a second one.
- The CRM works without the model: AI buttons explain why they are unavailable and everything else keeps running.

## Decision 3: self-contained folder

- `tools/` holds uv, CPython 3.12, Node 24 (checksum-verified) and Ollama; `models/` the model stores; `cache/` every
  cache, including `TEMP`. `scripts/setup.ps1` recreates all of them, so none is committed.
- `scripts/env.ps1` derives every path from its own location and points each tool at the project. Moving the folder
  moves the installation.
- Python is installed with `--no-registry`, and Ollama gets a home folder inside `cache/`, so nothing is written to the
  registry or the user profile.

## Consequences

- An installation takes about 10 GB, mostly models. In exchange, removing the CRM means deleting one folder.
- SQLite and a single API worker rule out concurrent heavy writers. Alembic and SQLAlchemy keep a move to PostgreSQL
  possible if that ever changes.
- The launch scripts are Windows-only. The API, gateway and web app themselves are cross-platform.
- `/health` on the API and the gateway stays unauthenticated: the launcher uses it to decide what to start.
