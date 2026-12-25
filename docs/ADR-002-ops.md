# ADR-002 — Operations: supervisors, logs, the WhatsApp auth ACL and fake mode

**Status:** accepted · **Context:** SPEC sections 2 (process control), 12 and 13; ADR-001.

## 1. Process supervision

**Decision.** `START_CRM.bat` → `scripts\start.ps1` starts one hidden PowerShell supervisor per long-running
process (`scripts\supervise.ps1 -Name api|gateway`). The supervisor launches the process, waits for it to exit
and launches it again after a back-off of **2, 5, 15, 60, 60 … seconds**. The back-off starts over when the
process had run for ≥ 10 minutes. After **10 restarts within 10 minutes** the supervisor gives up, appends one
line to `data\logs\supervisor.alerts.log` and exits with code 1.

| Process | Command | Working dir |
|---|---|---|
| api | `api\.venv\Scripts\python.exe -m app` (binds 127.0.0.1, or 0.0.0.0 when the `lan_enabled` setting is on; read at every start) | `api\` |
| gateway | `tools\node\node.exe gateway\dist\server.js` (always 127.0.0.1) | `gateway\` |

* A named mutex (`Local\SalesAI-supervise-<name>`) keeps one supervisor per process; a second
  `START_CRM.bat` finds the services healthy and starts nothing.
* Each child runs inside a hidden `cmd.exe` that redirects stdout/stderr to files (`Start-SalesAIBackground` in
  `env.ps1`): no console handle is inherited, so a caller capturing `start.ps1`'s output never hangs.
* State for diagnostics: `data\run\supervisor-<name>.json` (`status running|restarting|gave_up`, pids, restart
  count), read by `scripts\doctor.ps1`; deleted by `stop.ps1`.
* `scripts\stop.ps1` takes one process snapshot, stops the supervisors first (matched by
  `scripts\supervise.ps1` in their command line, so nothing respawns), then every descendant (children before
  parents), then any process of this folder still listening on 8820/8821, and the servers of `dev.ps1` windows
  (matched by their «SalesAI dev - » title). Other project processes (a pytest run, its test gateway on a free
  port, a hand-started Vite) are left alone unless `-All`. Ollama is never stopped without `-IncludeOllama`.
  `-DryRun` lists the processes that would be stopped.

**Why not** NSSM / Windows services (admin rights, a per-machine install, logs outside the folder), pm2 (another
runtime for two processes), a Python supervisor (it would die with the venv it supervises during `update.ps1`).
PowerShell is always present, keeps everything inside the project folder, and the logic is ~100 lines.

**Limits.** The supervisor watches process exit, not health: a hung API that still runs is not restarted (the
health page and `doctor.ps1` show it). Supervisors do not survive a logoff/reboot; the operator starts the CRM
with `START_CRM.bat` (NSSM services remain an option, SPEC 2). Stopping uses `TerminateProcess`: safe for
SQLite in WAL mode and for the gateway's disk outbox (both are restart-safe by design).

## 2. Log files (`data\logs`)

| File | Written by | Rotation |
|---|---|---|
| `api.log` | the API's own logger (`app.core.logging`) | 5 × 5 MB (`RotatingFileHandler`) |
| `api.out.log`, `api.err.log` | redirected stdout/stderr of the API (start-up failures, tracebacks that bypass logging). The supervisor sets `SALESAI_LOG_TO_STDOUT=false` so log lines are not duplicated here | renamed `.1` … `.5` at every (re)start |
| `gateway.out.log`, `gateway.err.log` | the gateway's pino JSON log (stdout) and stderr | at every (re)start |
| `supervisor.log` | both supervisors: start, exit code, run time, back-off | appended (small) |
| `supervisor.alerts.log` | a supervisor that gave up | appended, only on give-up |
| `ollama-server.log`, `ollama-server.err.log` | Ollama when the CRM starts it (`start-ollama.ps1`) | at every start |

The gateway log is not size-rotated while it runs (the redirect holds the file); a restart rotates it. At the
expected volume (one operator, tens of messages a day) this is a few MB a month.

## 3. ACL on `gateway\auth`

**Decision.** At every start, before the gateway is launched, `start.ps1` runs
`icacls gateway\auth /inheritance:r /grant:r *<current user SID>:(OI)(CI)F *S-1-5-18:(OI)(CI)F`: inherited
entries are removed and only the current Windows user and SYSTEM keep (inheritable) full control. SIDs are used
so the command does not depend on the Windows display language. The call is idempotent; a failure prints a
warning and the start continues (the CRM must not refuse to start over a permission problem). `doctor.ps1`
reports `gateway\auth access` as ok only when inheritance is off and no other identity is listed.

**Why.** `gateway\auth` holds the WhatsApp multi-device keys: whoever copies it can impersonate the company's
number (SPEC 12). Administrators are deliberately not granted access; they can still take ownership, which is
logged by Windows. Backups (`app.services.backups`, same user) can read the folder. `/T` (recursive) is not used:
it would strip inherited entries from files that have no explicit ones; the inheritable grants on the folder
propagate to the files instead.

## 4. Fake WhatsApp mode

**Decision.** `start.ps1 -Fake` (also `START_CRM.bat -Fake`) starts the gateway supervisor with `-Fake`, which
sets `FAKE_WA=1` for the gateway only; without the switch the variable is removed, so a value left in the
operator's shell can never put production into fake mode by accident. `scripts\dev.ps1 -Run` uses fake mode by
default (`-Real` for the Baileys driver). The fake driver (`gateway\src\fake.ts`) shows a QR, connects after
1.5 s, accepts sends without network traffic, emits sent/delivered/read receipts and answers by the last digit
of the number (`9` opts out). The mode is visible everywhere: the start screen («وضع تجريبي (FAKE_WA)»),
`/api/health` → `components.gateway.fake: true`, and `doctor.ps1`.

**Why.** Demos and operator training need the whole flow (campaign → receipts → reply → AI triage → deal)
without a phone or the risk of messaging real companies.

## 5. Other operational choices

* **Ollama is optional at start.** If `start-ollama.ps1` fails, `start.ps1` warns and continues: the CRM works
  without AI (SPEC 8 «proposes, never decides»), and the status screen shows the reason.
* **Status screen.** After both health checks pass, `start.ps1` reads `/api/health` once (waiting up to 5 s for
  components still `checking`) and prints the URL, LAN addresses when the API listens on 0.0.0.0, the model
  state (loaded on the GPU / ready / unavailable), and the gateway mode with each account's connection state.
* **Updates.** `update.ps1` takes a verified backup through `app.services.backups.create` *before*
  `alembic upgrade head` (`python -m app.cli backup` migrates first, so it is not used there), runs `npm ci` only
  when `package-lock.json` is newer than `node_modules\.package-lock.json` (or `-Force`), installs Playwright
  Chromium only when `cache\ms-playwright\chromium-*` is missing, and prints a timed summary.
* **Backups.** `backup.ps1` delegates to `python -m app.cli backup` (consistent online copy, verified) whenever the
  API venv exists, and keeps the file-zip fallback for a fresh machine; `-Keep` and `-Mirror` still apply.
* **Doctor.** `doctor.ps1` is read-only and exits 1 on any failure, so it can be scheduled or scripted (`-Json`).
