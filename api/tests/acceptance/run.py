"""Full-stack acceptance run against a
TEMPORARY copy of the database, with the WhatsApp gateway in fake mode. Never touches the real data.

    . .\\scripts\\env.ps1; cd api
    uv run python tests/acceptance/run.py [--keep] [--require-ai]

* A work folder ``cache\\acceptance\\<time>`` gets ``data\\crm.sqlite`` copied from the real one with SQLite's
  backup API (read-only on the source; an empty database when there is none), LAN access and the backup mirror
  switched off in the copy, and an acceptance admin created with the CLI.
* The API (``python -m app``) and the gateway (``node gateway\\dist\\server.js``, ``FAKE_WA=1``) start on free
  ports with ``SALESAI_ROOT`` / ``SALESAI_DATA_DIR`` pointing at the work folder. The real Ollama and
  Whisper are used when present; without them the AI and voice steps are SKIP (FAIL with ``--require-ai``).
* Steps: health, login, search, WhatsApp account (QR → connected), company + contact + number check, template
  + preview, campaign plan → render → approve → launch → «أرسل التالي الآن» → fake reply → AI cards → accept,
  suspected opt-out hold → release, automatic opt-out («لا تراسلوني»), sequence enroll → stop, voice memo on a
  sine WAV, e-mail draft → mailto, intake token → lead → task (+ dedupe, match, scope), webhook test with a
  signature check, backup → list → restore-prepare, reports.
* Prints a pass / fail / skip table with timings, stops both processes, deletes the work folder (kept on a
  failure or with ``--keep``) and exits 1 on any failure.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import hmac
import io
import json
import math
import os
import shutil
import socket
import sqlite3
import struct
import subprocess
import sys
import threading
import time
import traceback
import wave
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import httpx

API_DIR = Path(__file__).resolve().parents[2]
ROOT = API_DIR.parent
ADMIN = {"name": "اختبار القبول", "email": "acceptance@salesai.local", "password": "Acceptance#2026!"}
PHONE_REPLY = "0500009101"  # fake gateway: …1 answers «مهتم، أرسلوا التفاصيل والأسعار»
PHONE_QUIET = "0500009105"  # …5 stays silent
PHONE_STOP = "0500009106"
BH_ALL_DAY = {"days": [0, 1, 2, 3, 4, 5, 6], "start": "00:00", "end": "23:59", "timezone": "Asia/Riyadh"}

try:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
except Exception:  # noqa: BLE001
    pass


class Skip(Exception):
    """The step needs something this PC does not offer (the model, Whisper)."""


class Failed(AssertionError):
    pass


def check(condition: Any, message: str) -> None:
    if not condition:
        raise Failed(message)


# --------------------------------------------------------------------------------------------------------
# Results
# --------------------------------------------------------------------------------------------------------
class Results:
    def __init__(self) -> None:
        self.rows: list[tuple[str, str, float, str]] = []

    @contextlib.contextmanager
    def step(self, name: str) -> Iterator[None]:
        started = time.perf_counter()
        status, note = "PASS", ""
        try:
            yield
        except Skip as exc:
            status, note = "SKIP", str(exc)
        except Exception as exc:  # noqa: BLE001 - report and continue with the next step
            status, note = "FAIL", f"{type(exc).__name__}: {exc}"[:300]
            traceback.print_exc()
        seconds = time.perf_counter() - started
        self.rows.append((name, status, seconds, note))
        print(f"[{status}] {name} ({seconds:.1f} s) {note}", flush=True)

    def table(self) -> str:
        width = max(len(r[0]) for r in self.rows) if self.rows else 10
        lines = [f"{'step'.ljust(width)}  result  seconds  note", "-" * (width + 40)]
        for name, status, seconds, note in self.rows:
            lines.append(f"{name.ljust(width)}  {status:<6}  {seconds:7.1f}  {note}")
        counts = {s: sum(1 for r in self.rows if r[1] == s) for s in ("PASS", "FAIL", "SKIP")}
        lines.append("-" * (width + 40))
        lines.append(f"passed {counts['PASS']}, failed {counts['FAIL']}, skipped {counts['SKIP']}")
        return "\n".join(lines)

    @property
    def failed(self) -> bool:
        return any(r[1] == "FAIL" for r in self.rows)


# --------------------------------------------------------------------------------------------------------
# Processes
# --------------------------------------------------------------------------------------------------------
def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def wait_http(url: str, seconds: float) -> bool:
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            if httpx.get(url, timeout=2).status_code < 500:
                return True
        except httpx.HTTPError:
            pass
        time.sleep(0.5)
    return False


def kill_tree(proc: subprocess.Popen[bytes] | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True, check=False)
    else:
        proc.terminate()
    with contextlib.suppress(Exception):
        proc.wait(timeout=15)


def copy_database(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    if not source.exists():
        return
    src = sqlite3.connect(f"file:{source.as_posix()}?mode=ro", uri=True, timeout=10)
    dst = sqlite3.connect(target)
    try:
        src.backup(dst)
        # the copy never serves the LAN and never writes a mirror backup outside the work folder
        dst.execute("UPDATE settings SET value_json = 'false' WHERE key = 'lan_enabled'")
        row = dst.execute("SELECT value_json FROM settings WHERE key = 'backup'").fetchone()
        if row and row[0]:
            value = json.loads(row[0])
            if isinstance(value, dict):
                value["mirror_path"] = ""
                dst.execute("UPDATE settings SET value_json = ? WHERE key = 'backup'", (json.dumps(value),))
        dst.commit()
    finally:
        src.close()
        dst.close()


class Stack:
    def __init__(self, work: Path) -> None:
        self.work = work
        self.data = work / "data"
        self.api_port = free_port()
        self.gw_port = free_port()
        self.api_url = f"http://127.0.0.1:{self.api_port}"
        self.gw_url = f"http://127.0.0.1:{self.gw_port}"
        self.api: subprocess.Popen[bytes] | None = None
        self.gateway: subprocess.Popen[bytes] | None = None
        self.handles: list[Any] = []
        self.env = {
            **os.environ,
            "SALESAI_ROOT": str(work),
            "SALESAI_DATA_DIR": str(self.data),
            "SALESAI_KNOWLEDGE_DIR": str(ROOT / "knowledge"),
            "SALESAI_API_PORT": str(self.api_port),
            "SALESAI_GATEWAY_URL": self.gw_url,
            "SALESAI_GATEWAY_MEDIA_DIR": str(work / "gateway-data" / "media"),
            "SALESAI_LAN_ENABLED": "0",
            "PYTHONIOENCODING": "utf-8",
        }
        for key in ("SALESAI_TESTING",):
            self.env.pop(key, None)

    def python(self, *args: str) -> subprocess.CompletedProcess[bytes]:
        return subprocess.run(
            [sys.executable, *args], cwd=API_DIR, env=self.env, capture_output=True, check=False
        )

    def start(self) -> None:
        copy_database(ROOT / "data" / "crm.sqlite", self.data / "crm.sqlite")
        migrated = self.python("-m", "app.cli", "migrate")
        check(migrated.returncode == 0, f"migrate failed: {migrated.stderr.decode(errors='replace')[-400:]}")
        made = self.python(
            "-m",
            "app.cli",
            "create-admin",
            "--name",
            ADMIN["name"],
            "--email",
            ADMIN["email"],
            "--password",
            ADMIN["password"],
        )
        check(made.returncode == 0, f"create-admin failed: {made.stderr.decode(errors='replace')[-400:]}")
        log = (self.work / "api.log").open("wb")
        self.handles.append(log)
        self.api = subprocess.Popen(
            [sys.executable, "-m", "app"], cwd=API_DIR, env=self.env, stdout=log, stderr=log
        )
        check(wait_http(f"{self.api_url}/health", 120), "the API did not start (see api.log)")
        secrets = json.loads((self.data / "secrets.json").read_text(encoding="utf-8"))
        node = shutil.which("node") or str(ROOT / "tools" / "node" / "node.exe")
        gw_env = {
            **self.env,
            "FAKE_WA": "1",
            "FAKE_FAST": "1",
            "GATEWAY_PORT": str(self.gw_port),
            "API_WEBHOOK_URL": f"{self.api_url}/internal/wa/events",
            "GATEWAY_TOKEN": secrets["gateway_token"],
            "WEBHOOK_SECRET": secrets["webhook_secret"],
            "GATEWAY_DATA_DIR": str(self.work / "gateway-data"),
            "GATEWAY_AUTH_DIR": str(self.work / "gateway-auth"),
            "ATTACHMENTS_DIR": str(self.data / "attachments"),
            "LOG_LEVEL": "warn",
        }
        glog = (self.work / "gateway.log").open("wb")
        self.handles.append(glog)
        server_js = ROOT / "gateway" / "dist" / "server.js"
        check(server_js.exists(), "gateway\\dist\\server.js is missing: build the gateway first")
        self.gateway = subprocess.Popen(
            [node, str(server_js)], cwd=ROOT / "gateway", env=gw_env, stdout=glog, stderr=glog
        )
        check(wait_http(f"{self.gw_url}/health", 60), "the gateway did not start (see gateway.log)")
        self.gateway_token = secrets["gateway_token"]

    def stop(self) -> None:
        kill_tree(self.gateway)
        kill_tree(self.api)
        for handle in self.handles:  # our own log handles, else Windows keeps the work folder locked
            with contextlib.suppress(Exception):
                handle.close()


def remove_tree(path: Path, attempts: int = 10) -> bool:
    """Delete the work folder; Windows may hold a file of a just-killed process for a moment."""

    for _ in range(attempts):
        shutil.rmtree(path, ignore_errors=True)
        if not path.exists():
            return True
        time.sleep(1.0)
    return False


# --------------------------------------------------------------------------------------------------------
# HTTP helpers
# --------------------------------------------------------------------------------------------------------
class Api:
    def __init__(self, base: str) -> None:
        self.base = base
        self.c = httpx.Client(base_url=base, timeout=240, headers={"Origin": base})

    def call(self, method: str, path: str, expect: int | tuple[int, ...] | None = None, **kw: Any) -> Any:
        r = self.c.request(method, path, **kw)
        try:
            body = r.json()
        except ValueError:
            body = r.text
        if expect is not None:
            allowed = expect if isinstance(expect, tuple) else (expect,)
            check(r.status_code in allowed, f"{method} {path} -> {r.status_code} {str(body)[:300]}")
        self.last = r
        return body

    def get(self, path: str, expect: Any = 200, **kw: Any) -> Any:
        return self.call("GET", path, expect, **kw)

    def post(self, path: str, expect: Any = (200, 201), **kw: Any) -> Any:
        return self.call("POST", path, expect, **kw)

    def patch(self, path: str, expect: Any = 200, **kw: Any) -> Any:
        return self.call("PATCH", path, expect, **kw)


def wait_for(fn: Callable[[], Any], seconds: float, what: str, every: float = 1.0) -> Any:
    deadline = time.time() + seconds
    while time.time() < deadline:
        value = fn()
        if value:
            return value
        time.sleep(every)
    raise Failed(f"timed out waiting for {what}")


def sine_wav(seconds: float = 2.0, freq: float = 440.0, rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    w = wave.open(buf, "wb")
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(rate)
    frames = b"".join(
        struct.pack("<h", int(12000 * math.sin(2 * math.pi * freq * i / rate)))
        for i in range(int(seconds * rate))
    )
    w.writeframes(frames)
    w.close()
    return buf.getvalue()


def jid(phone: str) -> str:
    return "966" + phone.lstrip("0") + "@s.whatsapp.net"


# --------------------------------------------------------------------------------------------------------
# The scenario
# --------------------------------------------------------------------------------------------------------
def scenario(stack: Stack, res: Results, require_ai: bool) -> None:  # noqa: C901, PLR0915
    api = Api(stack.api_url)
    st: dict[str, Any] = {}

    def need_ai() -> None:
        if not st.get("ai"):
            if require_ai:
                raise Failed("the model is not available (--require-ai)")
            raise Skip("the model is not available on this PC")

    with res.step("health: API, database, fake gateway"):
        body = httpx.get(f"{stack.api_url}/health", timeout=10).json()
        db = body.get("db")
        check(db == "ok" or (isinstance(db, dict) and db.get("status") == "ok"), f"health db {db}")

        def gateway_ok() -> Any:
            g = (
                httpx.get(f"{stack.api_url}/health", timeout=10)
                .json()
                .get("components", {})
                .get("gateway", {})
            )
            return g if g.get("reachable") and g.get("fake") else None

        wait_for(gateway_ok, 30, "the gateway component")

    with res.step("login (acceptance admin)"):
        out = api.post(
            "/api/auth/login", json={"email": ADMIN["email"], "password": ADMIN["password"]}, expect=200
        )
        check(out.get("user", {}).get("role") == "admin", "not an admin")
        ai = api.get("/api/ai/status")
        st["ai"] = bool(ai.get("enabled") and (ai.get("ollama") or {}).get("status") in ("ok", "degraded"))
        print(f"    model available: {st['ai']}")

    with res.step("search"):
        for q in ("شركة", "0500", "الرياض"):
            out = api.get("/api/search", params={"q": q})
            check(isinstance(out, dict), "search answer")

    with res.step("WhatsApp account: create, QR, connected (fake)"):
        acc = api.post("/api/wa/accounts", json={"label": "قبول-حساب", "is_default": False}, expect=201)
        st["account"] = acc["id"]
        api.post(f"/api/wa/accounts/{acc['id']}/connect", json={"method": "qr"}, expect=200)

        def connected() -> Any:
            s = api.get(f"/api/wa/accounts/{acc['id']}/status")
            return s if (s.get("account") or {}).get("status") == "connected" else None

        wait_for(connected, 30, "the account to connect")

    with res.step("company + contacts + WhatsApp number check"):
        company = api.post(
            "/api/companies", json={"name": "قبول-شركة الاختبار", "city": "الرياض"}, expect=201
        )
        st["company"] = company["id"]
        contacts = []
        for name, phone in (("قبول-محمد", PHONE_REPLY), ("قبول-سالم", PHONE_QUIET), ("قبول-فهد", PHONE_STOP)):
            body = {
                "company_id": company["id"],
                "full_name": name,
                "is_decision_maker": True,
                "channels": [{"value_raw": phone}],
            }
            contacts.append(api.post("/api/contacts", json=body, expect=201))
        st["contacts"] = contacts
        channel_ids = [c["channels"][0]["id"] for c in contacts]
        out = api.post(
            "/api/wa/check", json={"channel_ids": channel_ids, "account_id": st["account"]}, expect=200
        )
        results = out.get("results") or []
        check(len(results) == 3 and all(r.get("exists") for r in results), f"number check {out}")

    with res.step("template + preview"):
        body = (
            "السلام عليكم {{ contact.first_name }}،\nمعك فريق معمار.\n{{ ai_hook }}\n"
            "وإن لم يكن الموضوع مناسبًا يكفي الرد بكلمة توقف."
        )
        tpl = api.post(
            "/api/templates", json={"name": "قبول-قالب", "body": body, "purpose": "opening"}, expect=201
        )
        st["template"] = tpl["id"]
        out = api.post(
            f"/api/templates/{tpl['id']}/preview",
            json={"company_id": st["company"], "contact_id": st["contacts"][0]["id"], "seed": "1"},
            expect=200,
        )
        check(out.get("text") and not out.get("missing_variables"), f"preview {out}")

    with res.step("campaign: plan → render → approve → launch → «أرسل التالي الآن»"):
        now = datetime.now(UTC)
        mode = "variables+ai_hook" if st.get("ai") else "variables"
        camp = api.post(
            "/api/campaigns",
            expect=201,
            json={
                "name": "قبول-حملة",
                "template_id": st["template"],
                "personalization_mode": mode,
                "approval_mode": "review_all",
                "window_start": (now + timedelta(minutes=2)).isoformat(),
                "window_end": (now + timedelta(hours=3)).isoformat(),
                "business_hours_json": BH_ALL_DAY,
                "wa_account_ids": [st["account"]],
                "min_gap_seconds": 5,
                "jitter_pct": 0,
                "dedupe_days": 0,
            },
        )
        cid = st["campaign"] = camp["id"]
        api.post(
            f"/api/campaigns/{cid}/audience", json={"filter": {"company_ids": [st["company"]]}}, expect=200
        )
        plan = api.post(f"/api/campaigns/{cid}/plan", json={}, expect=200)
        first = datetime.fromisoformat(plan["first_send_at"])
        check(first < now + timedelta(minutes=2, seconds=10), f"first send at the window start, got {first}")
        api.post(f"/api/campaigns/{cid}/render", json={}, expect=200)
        rows = api.get(f"/api/campaigns/{cid}/recipients")["items"]
        check(rows, "no recipients")
        for r in rows:
            reasons = {x["code"] for x in (r.get("preflight") or {}).get("reasons", [])}
            check("ai_hook_missing" not in reasons or mode == "variables", f"hook missing: {reasons}")
            if r.get("color") != "red":
                api.patch(f"/api/campaigns/{cid}/recipients/{r['id']}", json={"status": "approved"})
        api.post(f"/api/campaigns/{cid}/launch", json={}, expect=200)
        api.post(f"/api/campaigns/{cid}/send-next-now", json={}, expect=200)

        def sent() -> Any:
            items = api.get(f"/api/campaigns/{cid}/recipients")["items"]
            return [r for r in items if r.get("status") in ("sent", "delivered", "read", "replied")]

        wait_for(sent, 60, "the first send")

    with res.step("fake reply → conversation replied"):

        def replied() -> Any:
            items = api.get("/api/conversations", params={"company_id": st["company"]})["items"]
            return [c for c in items if c.get("state") in ("replied", "engaged")]

        conv = wait_for(replied, 60, "the fake reply")[0]
        st["conversation"] = conv["id"]

    with res.step("AI cards on the reply → accept (offer policy holds)"):
        need_ai()

        def cards() -> Any:
            items = api.get(
                "/api/ai/suggestions", params={"conversation_id": st["conversation"], "status": "pending"}
            )["items"]
            return items or None

        items = wait_for(cards, 180, "the triage suggestions", every=3)
        for s in items:
            flags = (s.get("payload") or {}).get("flags") or []
            check(
                not any(
                    f.startswith("forbidden:") or f in ("internal_leak", "unsupported_claim", "link")
                    for f in flags
                ),
                f"a hard-flagged text was offered: {flags}",
            )
        update = [s for s in items if s["kind"] == "update"]
        if update:
            api.post(f"/api/ai/suggestions/{update[0]['id']}/accept", json={}, expect=200)
        reply = [s for s in items if s["kind"] == "reply"]
        if reply:
            api.post(
                f"/api/ai/suggestions/{reply[0]['id']}/accept",
                json={"final_text": "شكرًا لكم، نرسل التفاصيل الآن."},
                expect=200,
            )

    def inject(phone: str, text: str) -> None:
        r = httpx.post(
            f"{stack.gw_url}/accounts/{st['account']}/fake/inbound",
            json={"jid": jid(phone), "text": text, "push_name": "قبول"},
            headers={"X-Gateway-Token": stack.gateway_token},
            timeout=30,
        )
        check(r.status_code < 300, f"fake inbound {r.status_code} {r.text[:200]}")

    with res.step("suspected opt-out → hold → release"):
        inject(PHONE_QUIET, "لا أرغب حالياً، تواصلوا بعد شهرين")

        def held() -> Any:
            items = api.get("/api/conversations", params={"intent": "suspected_opt_out"})["items"]
            return [c for c in items if c.get("company_id") == st["company"]]

        conv = wait_for(held, 30, "the suspected opt-out")[0]
        out = api.post(f"/api/conversations/{conv['id']}/release-hold", json={"resume": False}, expect=200)
        check(out.get("conversation", {}).get("state") != "opted_out", "released, not opted out")

    with res.step("automatic opt-out («خلاص لا تراسلوني»)"):
        inject(PHONE_STOP, "خلاص لا تراسلوني")

        def opted() -> Any:
            items = api.get("/api/conversations", params={"company_id": st["company"]})["items"]
            return [c for c in items if c.get("state") == "opted_out"]

        wait_for(opted, 30, "the automatic opt-out")

    with res.step("sequence: create → enroll → stop"):
        seq = api.post(
            "/api/sequences",
            expect=201,
            json={
                "name": "قبول-تسلسل",
                "steps": [{"delay_days": 3, "relative_to": "send", "template_id": st["template"]}],
            },
        )
        api.post(f"/api/sequences/{seq['id']}/enroll", json={"company_ids": [st["company"]]}, expect=200)
        items = api.get("/api/enrollments", params={"sequence_id": seq["id"]})["items"]
        if items:
            out = api.post(f"/api/enrollments/{items[0]['id']}/stop", json={}, expect=200)
            check(out.get("state") == "stopped_manual", f"stop {out}")

    with res.step("voice memo on a sine WAV (no speech → 422)"):
        r = api.c.post(
            "/api/voice/memo",
            files={"file": ("tone.wav", sine_wav(), "audio/wav")},
            data={"company_id": st["company"]},
        )
        if r.status_code == 503:
            if require_ai:
                raise Failed("Whisper is not available (--require-ai)")
            raise Skip("Whisper is not available on this PC")
        check(r.status_code == 422, f"memo on a sine -> {r.status_code} {r.text[:200]}")

    with res.step("e-mail draft (AI) → mailto"):
        mail = api.get(
            "/api/email/mailto",
            params={"contact_id": st["contacts"][0]["id"], "subject": "عرض", "body": "السلام عليكم"},
            expect=(200, 422),
        )
        if api.last.status_code == 200:
            check(str(mail.get("url", "")).startswith("mailto:"), f"mailto {mail}")
        need_ai()
        out = api.post(
            "/api/email/draft", json={"company_id": st["company"], "purpose": "followup"}, expect=200
        )
        check(out.get("output", {}).get("subject"), "draft subject")

    with res.step("intake token → lead → task (+ dedupe, match, scope)"):
        tok = api.post("/api/tokens", json={"name": "قبول-موقع"}, expect=201)
        check(tok["scopes"] == ["intake"], f"default scope {tok['scopes']}")
        site = httpx.Client(
            base_url=stack.api_url, timeout=60, headers={"Authorization": f"Bearer {tok['token']}"}
        )
        lead = {
            "company_name": "قبول-شركة من الموقع",
            "contact_name": "زائر القبول",
            "phone": "0500009107",
            "note": "نرغب في عرض",
        }
        r = site.post("/api/intake/lead", json=lead)
        check(r.status_code == 201, f"lead {r.status_code} {r.text[:200]}")
        task_id = r.json()["task_id"]
        r2 = site.post("/api/intake/lead", json=lead)
        check(r2.status_code == 200 and r2.json()["duplicate"], "dedupe")
        r3 = site.post("/api/intake/lead", json={"company_name": "اسم آخر", "phone": PHONE_REPLY})
        check(r3.status_code == 201 and r3.json()["pending_review"], "match is read-only")
        check(site.get("/api/companies").status_code == 403, "intake scope must not read companies")
        task = api.get(f"/api/tasks/{task_id}")
        due = datetime.fromisoformat(task["due_at"])
        check(due > datetime.now(UTC) + timedelta(minutes=50), f"task due {due}")

    with res.step("webhook: local receiver, signed test delivery"):
        received: list[dict[str, Any]] = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                n = int(self.headers.get("Content-Length") or 0)
                received.append({"headers": dict(self.headers), "body": self.rfile.read(n)})
                self.send_response(200)
                self.end_headers()

            def log_message(self, *args: Any) -> None:
                return

        port = free_port()
        server = HTTPServer(("127.0.0.1", port), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            hook = api.post(
                "/api/webhooks", json={"url": f"http://127.0.0.1:{port}/hook", "events": ["*"]}, expect=201
            )
            check(hook["is_local"] is True, "a loopback URL is marked local")
            out = api.post(f"/api/webhooks/{hook['id']}/test", json={}, expect=200)
            check(out["delivered"], f"test {out}")
            rec = received[-1]
            ts, sig = rec["headers"].get("X-SalesAI-Timestamp"), rec["headers"].get("X-SalesAI-Signature")
            mac = hmac.new(
                hook["secret"].encode(), ts.encode() + b"." + rec["body"], hashlib.sha256
            ).hexdigest()
            check(hmac.compare_digest("sha256=" + mac, sig or ""), "signature")
            bad = api.post(
                "/api/webhooks", json={"url": "http://user:pw@127.0.0.1:1/x", "events": ["*"]}, expect=422
            )
            check(bad["error"]["code"] == "url_credentials", "credentials refused")
        finally:
            server.shutdown()

    with res.step("backup → list → restore-prepare (work copy)"):
        made = api.post("/api/backups", json={"reason": "اختبار القبول"}, expect=201)
        names = [b.get("name") for b in api.get("/api/backups")]
        check(made["name"] in names, "listed")
        out = api.post(f"/api/backups/{made['name']}/restore", json={"confirm": "RESTORE"}, expect=200)
        check(out, "restore prepared")

    with res.step("reports"):
        for path in (
            "/api/reports/overview?range=7d",
            "/api/reports/funnel?by=campaign",
            "/api/reports/campaigns",
            "/api/reports/activity",
            "/api/reports/pipeline",
            "/api/reports/reply-heatmap",
            "/api/reports/response-times",
            "/api/reports/templates",
        ):
            api.get(path, expect=200)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--keep", action="store_true", help="keep the work folder")
    parser.add_argument(
        "--require-ai", action="store_true", help="fail (not skip) without the model / Whisper"
    )
    args = parser.parse_args()
    work = ROOT / "cache" / "acceptance" / datetime.now().strftime("%Y%m%d-%H%M%S")
    work.mkdir(parents=True, exist_ok=True)
    print(f"acceptance work folder: {work}")
    res = Results()
    stack = Stack(work)
    try:
        with res.step("start: copy the database, migrate, API + fake gateway"):
            stack.start()
        if not res.failed:
            scenario(stack, res, args.require_ai)
    finally:
        stack.stop()
    print()
    print(res.table())
    if res.failed or args.keep:
        print(f"work folder kept: {work}")
    elif not remove_tree(work):
        print(f"could not delete the work folder (a file is still in use): {work}")
        return 1
    with contextlib.suppress(OSError):
        (ROOT / "cache" / "acceptance").rmdir()  # only when empty
    return 1 if res.failed else 0


if __name__ == "__main__":
    sys.exit(main())
