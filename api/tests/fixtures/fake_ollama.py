"""A fake Ollama server for the AI tests (``/api/version``, ``/api/tags``, ``/api/ps``, ``/api/chat``).

``/api/chat`` reads the job marker the runner puts at the top of the system prompt (``[job:<kind> v1]``) and
returns schema-conformant canned JSON built from the prompt itself (the company fact in the MEMORY, the
THREAD,
the TEXT...). Switches:

* ``invalid_once`` / ``invalid_always``: kinds whose next / every answer is not JSON (retry and failure);
* ``drop_placeholder``: proofread/template_variants answers lose their first ``{{...}}``;
* ``overrides[kind]``: a dict or ``callable(request_body) -> dict`` answer;
* ``error``: ``"oom"`` | ``"not_found"`` makes ``/api/chat`` and ``/api/generate`` fail like Ollama does;
* ``gpu_percent``, ``loaded``, ``installed``: what ``/api/ps`` and ``/api/tags`` report;
* ``/api/generate`` with an empty prompt is Ollama's load call: it waits ``load_delay`` seconds (and for
  ``load_gate``, when set), then marks the model ``loaded`` (``keep_alive`` 0 unloads it) and answers
  ``done_reason: "load"`` (see ``loads()``).

Every request body is kept in ``requests`` so tests can assert on options (no ``num_ctx``, temperature,
think, keep_alive).

Also provides the pytest fixtures shared by ``tests/test_5_*.py`` (import them into the test module).
"""

from __future__ import annotations

import json
import re
import threading
import time
from collections.abc import Callable, Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

KNOWLEDGE_DIR = Path(__file__).resolve().parents[3] / "knowledge"
JOB_RE = re.compile(r"\[job:(\w+)")
PHONE_RE = re.compile(r"(?:\+?966|0)5\d{8}")
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
PLACEHOLDER_RE = re.compile(r"\{\{.*?\}\}|\{%.*?%\}|\{[^{}%\n]*\|[^{}%\n]*\}", re.S)


def _fence(text: str, tag: str) -> str:
    m = re.search(rf"<<<{re.escape(tag)}\n(.*?)\n{re.escape(tag)}>>>", text, re.S)
    return m.group(1) if m else ""


def _line_value(text: str, label: str) -> str:
    m = re.search(rf"^- {re.escape(label)}(?: \([^)]*\))?: (.+)$", text, re.M)
    return m.group(1).strip() if m else ""


class FakeOllama:
    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []
        self.reset()
        handler = self._handler()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    # -- control ---------------------------------------------------------------------------------------
    def reset(self) -> None:
        self.requests = []
        self.invalid_once: set[str] = set()
        self.invalid_always: set[str] = set()
        self.drop_placeholder = False
        self.overrides: dict[str, dict[str, Any] | Callable[[dict[str, Any]], dict[str, Any]]] = {}
        self.error: str | None = None
        self.gpu_percent = 100.0
        self.loaded = True
        self.installed = True
        self.model = "crm-assistant"
        self.load_delay = 0.0
        self.load_gate: threading.Event | None = None  # a load finishes only once this is set

    @property
    def url(self) -> str:
        host, port = self.server.server_address[:2]
        return f"http://{host}:{port}"

    def start(self) -> FakeOllama:
        self.thread.start()
        return self

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def chats(self, kind: str | None = None) -> list[dict[str, Any]]:
        out = [r for r in self.requests if r.get("_path") == "/api/chat"]
        if kind:
            out = [r for r in out if r.get("_job") == kind]
        return out

    def loads(self) -> list[dict[str, Any]]:
        """``/api/generate`` requests (the keeper's load / keep-alive calls)."""

        return [r for r in list(self.requests) if r.get("_path") == "/api/generate"]

    # -- answers ---------------------------------------------------------------------------------------
    def answer(self, body: dict[str, Any]) -> tuple[str, str]:
        messages = body.get("messages") or []
        system = next((m["content"] for m in messages if m.get("role") == "system"), "")
        user = next((m["content"] for m in reversed(messages) if m.get("role") == "user"), "")
        first_user = next((m["content"] for m in messages if m.get("role") == "user"), "")
        m = JOB_RE.search(system)
        kind = m.group(1) if m else "unknown"
        body["_job"] = kind
        if kind in self.invalid_once or kind in self.invalid_always:
            self.invalid_once.discard(kind)
            return kind, "{not json"
        override = self.overrides.get(kind)
        if override is not None:
            data = override(body) if callable(override) else override
            return kind, json.dumps(data, ensure_ascii=False)
        builder = getattr(self, f"_{kind}", None)
        data = builder(system, first_user, user) if builder else {}
        return kind, json.dumps(data, ensure_ascii=False)

    def _company_fact(self, system: str) -> tuple[str, str]:
        for label in ("المشروع/الحالة المختصرة", "دليل النشاط/المشروع الحديث", "اسم الشركة"):
            value = _line_value(system, label)
            if value:
                return label, value
        return "اسم الشركة", "شركة"

    def _proofread(self, system: str, user: str, last: str) -> dict[str, Any]:
        text = _fence(user, "TEXT")
        corrected = text.replace("شكرا", "شكرًا").replace("انشاء الله", "إن شاء الله")
        if self.drop_placeholder:
            ph = PLACEHOLDER_RE.search(corrected)
            if ph:
                corrected = corrected.replace(ph.group(0), "الاسم", 1)
        changes = []
        if "شكرا" in text:
            changes.append({"from": "شكرا", "to": "شكرًا", "reason": "تنوين الفتح"})
        if "انشاء الله" in text:
            changes.append({"from": "انشاء الله", "to": "إن شاء الله", "reason": "إملاء"})
        return {"corrected_text": corrected, "changes": changes, "tone_flags": [], "structure_ok": True}

    def _hook_sentence(self, system: str, user: str, last: str) -> dict[str, Any]:
        label, value = self._company_fact(system)
        return {"sentence": f"لاحظت أن مشروعكم {value[:120]}", "cited_field": label}

    def _opening_drafts(self, system: str, user: str, last: str) -> dict[str, Any]:
        label, value = self._company_fact(system)
        sender = re.search(r"^SENDER: (.+)$", user, re.M)
        sender_name = sender.group(1).strip() if sender else "عبدالله"
        styles = ["مباشرة", "مبنية على المشروع", "مبنية على مشكلة التسليمات"]
        drafts = []
        for style in styles:
            text = (
                f"السلام عليكم،\nمعك {sender_name} من فريق معمار.\nلاحظت أن {value[:90]}.\n"
                "معمار منصة لاستلام كل مرحلة بمحضر معتمد، ومتابعة كل ملاحظة حتى تُغلق.\n"
                "هل أنت الشخص المناسب للحديث عن الاستلام في المشروع؟\n"
                "وإن لم يكن الموضوع مناسبًا يكفي الرد بكلمة توقف."
            )
            drafts.append({"style": style, "text": text, "cited_field": label, "cited_fact": value})
        return {"drafts": drafts}

    def _reply_triage(self, system: str, user: str, last: str) -> dict[str, Any]:
        thread = _fence(user, "THREAD")
        inbound = "\n".join(line for line in thread.splitlines() if "] نحن:" not in line)
        phones = PHONE_RE.findall(inbound)
        emails = EMAIL_RE.findall(inbound)
        name_m = re.search(r"(?:مع|تواصلوا مع)\s+(?:م\.|المهندس|الأستاذ)?\s*([؀-ۿ]+)", inbound)
        role_m = re.search(r"(مدير [؀-ۿ]+)", inbound)
        if "توقف" in inbound or "لا ترسل" in inbound:
            intent = "opt_out"
        elif phones and name_m:
            intent = "redirect_to"
        elif "سعر" in inbound or "بكم" in inbound:
            intent = "wants_price"
        else:
            intent = "question"
        empty = {"name": "", "role": "", "phone": "", "email": ""}
        new_contact = empty
        if phones or emails:
            new_contact = {
                "name": name_m.group(1) if name_m else "",
                "role": role_m.group(1) if role_m else "",
                "phone": phones[0] if phones else "",
                "email": emails[0] if emails else "",
            }
        replies = [
            {"label": "شكر وتأكيد", "text": "وعليكم السلام، شكرًا لك. سنتواصل معه إن شاء الله."},
            {"label": "عرض توضيحي", "text": "شكرًا لك، يسعدنا ترتيب عرض توضيحي على مشروعكم."},
            {"label": "سؤال قصير", "text": "شكرًا لك، هل هو المسؤول عن الاستلام في المشروع؟"},
        ]
        if intent == "opt_out":
            replies = [
                {"label": "ختام", "text": "تم، نعتذر عن الإزعاج ولن تصلك رسائل أخرى منا. بالتوفيق."}
            ] * 3
        return {
            "intent": intent,
            "interest_score": 10 if intent == "opt_out" else 55,
            "entities": {
                "names": [name_m.group(1)] if name_m else [],
                "roles": [role_m.group(1)] if role_m else [],
                "phones": phones,
                "emails": emails,
                "dates": [],
                "projects": [],
                "objections": [],
            },
            "summary": "أحال العميل التواصل إلى شخص آخر."
            if intent == "redirect_to"
            else "رد العميل على رسالتنا.",
            "suggested_replies": replies,
            "suggested_updates": {
                "lifecycle_stage": "lost" if intent == "opt_out" else "contacted",
                "deal_stage_hint": "",
                "next_followup_days": 0 if intent == "opt_out" else 2,
                # plain strings (schema v4: Ollama never enforced the keys of task objects, so the model's
                # tasks were dropped in every real run)
                "tasks": [] if intent == "opt_out" else ["الاتصال بالشخص المحال إليه"],
                "new_contact": empty if intent == "opt_out" else new_contact,
                "opt_out": intent == "opt_out",
            },
            "needs_attention": intent == "opt_out",
        }

    def _contact_extract(self, system: str, user: str, last: str) -> dict[str, Any]:
        text = _fence(user, "TEXT")
        contacts = []
        for line in text.splitlines():
            phones = PHONE_RE.findall(line)
            emails = EMAIL_RE.findall(line)
            if not (phones or emails):
                continue
            name = re.sub(r"[\d+@\w.\-]*@[\w.\-]+|(?:\+?966|0)5\d{8}|[:،,]", " ", line)
            name = " ".join(w for w in name.split() if re.match(r"^[؀-ۿ]+$", w))[:60]
            contacts.append({"name": name, "role": "", "phones": phones, "emails": emails, "confidence": 0.9})
        return {"contacts": contacts}

    def _thread_summary(self, system: str, user: str, last: str) -> dict[str, Any]:
        return {
            "summary": "تواصل العميل وسأل عن المنصة، ونحن بانتظار ترتيب الخطوة التالية.",
            "open_questions": ["هل يوجد تطبيق جوال؟"],
            "next_step": "الاتصال لترتيب عرض توضيحي.",
        }

    def _template_variants(self, system: str, user: str, last: str) -> dict[str, Any]:
        body = _fence(user, "TEMPLATE")
        variants = []
        for label, extra in (("A", "باختصار، "), ("B", "بلطف، "), ("C", "")):
            text = extra + body
            if self.drop_placeholder and label == "B":
                ph = PLACEHOLDER_RE.search(text)
                if ph:
                    text = text.replace(ph.group(0), "")
            variants.append({"label": label, "body": text, "note": f"صياغة {label}"})
        return {"variants": variants}

    def _objection_answer(self, system: str, user: str, last: str) -> dict[str, Any]:
        quote = "لا ترتبط معمار بمنصة إيجار ولا نفاذ ولا سداد"
        if quote in system:
            return {
                "answer": "لا، لا ترتبط معمار بمنصة إيجار؛ تُدار العقود والتحصيل والسندات داخل نسختكم.",
                "cited_facts": [quote],
                "needs_team": False,
            }
        return {
            "answer": "غير منشور، وأرجع لك بإجابة من فريق معمار.",
            "cited_facts": [],
            "needs_team": True,
        }

    def _shift_summary(self, system: str, user: str, last: str) -> dict[str, Any]:
        return {
            "done": ["متابعة الردود الواردة"],
            "pending": ["الاتصال بالعملاء المهتمين"],
            "risks": [],
            "handover_text": "انتهت الوردية بمتابعة الردود، وتبقى مكالمات المتابعة للوردية التالية.",
        }

    def _daily_digest(self, system: str, user: str, last: str) -> dict[str, Any]:
        return {"digest_md": "**ملخص اليوم**\n\n## ابدأ بـ\n- راجع الردود المنتظرة\n- نفّذ متابعات اليوم"}

    def _email_draft(self, system: str, user: str, last: str) -> dict[str, Any]:
        label, value = self._company_fact(system)
        body = (
            "السلام عليكم،\nمعك عبدالله من فريق معمار.\n"
            f"لاحظت أن {value[:90]}.\n"
            "معمار منصة لمتابعة استلام المراحل والملاحظات حتى تُغلق.\n"
            "هل يناسبكم اتصال قصير هذا الأسبوع؟\nمع التحية،\nفريق معمار"
        )
        return {
            "subject": "منصة معمار لمشاريعكم",
            "body_text": body,
            "body_markdown": "<script>alert(1)</script>**السلام عليكم**\n\n" + body,
            "cited_fact": value,
        }

    def _call_note_structure(self, system: str, user: str, last: str) -> dict[str, Any]:
        text = _fence(user, "TRANSCRIPT")
        phones = PHONE_RE.findall(text)
        return {
            "interaction": {
                "outcome": "callback",
                "next_action": "معاودة الاتصال يوم الأحد",
                "contacts": [
                    {
                        "name": "خالد",
                        "role": "مدير المشاريع",
                        "phone": phones[0] if phones else "",
                        "email": "",
                    }
                ],
            },
            "summary": "طلب العميل معاودة الاتصال.",
        }

    # -- HTTP ------------------------------------------------------------------------------------------
    def _handler(self) -> type[BaseHTTPRequestHandler]:
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:  # quiet
                return

            def _send(self, status: int, payload: Any, ndjson: list[dict[str, Any]] | None = None) -> None:
                if ndjson is not None:
                    data = "\n".join(json.dumps(x, ensure_ascii=False) for x in ndjson).encode("utf-8")
                    ctype = "application/x-ndjson"
                else:
                    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                    ctype = "application/json"
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self) -> None:  # noqa: N802
                fake.requests.append({"_path": self.path})
                name = f"{fake.model}:latest"
                if self.path == "/api/version":
                    self._send(200, {"version": "0.0.0-fake"})
                elif self.path == "/api/tags":
                    self._send(200, {"models": [{"name": name}] if fake.installed else []})
                elif self.path == "/api/ps":
                    size = 7_000_000_000
                    models = []
                    if fake.loaded:
                        models.append(
                            {
                                "name": name,
                                "size": size,
                                "size_vram": int(size * fake.gpu_percent / 100),
                                "context_length": 16384,
                            }
                        )
                    self._send(200, {"models": models})
                else:
                    self._send(404, {"error": "not found"})

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length) or b"{}")
                body["_path"] = self.path
                body["_at"] = time.monotonic()
                fake.requests.append(body)
                if self.path not in ("/api/chat", "/api/generate"):
                    self._send(404, {"error": "not found"})
                    return
                if fake.error == "oom":
                    self._send(
                        500, {"error": "model requires more system memory: cudaMalloc failed: out of memory"}
                    )
                    return
                if fake.error == "not_found":
                    self._send(404, {"error": f"model '{fake.model}' not found"})
                    return
                if self.path == "/api/generate":
                    if body.get("prompt"):
                        self._send(400, {"error": "the fake only knows the load call (empty prompt)"})
                        return
                    if fake.load_delay:
                        time.sleep(fake.load_delay)
                    if fake.load_gate:
                        fake.load_gate.wait(30)
                    fake.loaded = body.get("keep_alive") not in (0, "0", "0s")
                    self._send(
                        200,
                        {"model": body.get("model"), "response": "", "done": True, "done_reason": "load"},
                    )
                    return
                _kind, content = fake.answer(body)
                if body.get("stream"):
                    chunks = [content[i : i + 8] for i in range(0, len(content), 8)]
                    lines = [{"message": {"role": "assistant", "content": c}, "done": False} for c in chunks]
                    lines.append({"message": {"role": "assistant", "content": ""}, "done": True})
                    self._send(200, None, ndjson=lines)
                    return
                self._send(
                    200,
                    {
                        "model": body.get("model"),
                        "message": {"role": "assistant", "content": content},
                        "done": True,
                        "prompt_eval_count": len(json.dumps(body.get("messages"), ensure_ascii=False)) // 4,
                        "eval_count": len(content) // 3,
                    },
                )

        return Handler


# --------------------------------------------------------------------------------------------------------
# Pytest fixtures shared by tests/test_5_*.py
# --------------------------------------------------------------------------------------------------------
@pytest.fixture(scope="session")
def fake_ollama_server() -> Iterator[FakeOllama]:
    server = FakeOllama().start()
    yield server
    server.stop()


@pytest.fixture
def fake(fake_ollama_server: FakeOllama) -> Iterator[FakeOllama]:
    fake_ollama_server.reset()
    yield fake_ollama_server
    fake_ollama_server.reset()


@pytest.fixture
def ai_settings(tmp_path: Path, template_db: Path, fake: FakeOllama):  # noqa: ANN201
    import shutil

    from tests.conftest import make_settings

    s = make_settings(tmp_path, ollama_url=fake.url, knowledge_dir=KNOWLEDGE_DIR)
    s.ensure_dirs()
    shutil.copyfile(template_db, s.db_path)
    return s


@pytest.fixture
def ai_app(ai_settings, monkeypatch: pytest.MonkeyPatch):  # noqa: ANN001, ANN201
    from app.ai import hooks, runtime
    from app.main import create_app

    monkeypatch.setattr(runtime, "AUTO_HOOKS", True)
    monkeypatch.setattr(hooks, "TRIAGE_DEBOUNCE_SECONDS", 0.0)
    runtime.status_cache.clear()
    hooks._hook_cache.clear()
    return create_app(ai_settings)


@pytest.fixture
def ai_client(ai_app):  # noqa: ANN001, ANN201
    from fastapi.testclient import TestClient

    from app.core.config import Settings, set_settings

    with TestClient(ai_app) as c:
        yield c
    set_settings(Settings())


@pytest.fixture
def ai_admin(ai_client):  # noqa: ANN001, ANN201
    from tests.conftest import bootstrap

    bootstrap(ai_client)
    return ai_client


@pytest.fixture
def ai_operator(ai_admin, ai_app):  # noqa: ANN001, ANN201
    from tests.conftest import OPERATOR, login_client

    r = ai_admin.post("/api/users", json=OPERATOR)
    assert r.status_code == 201, r.text
    return login_client(ai_app, OPERATOR["email"], OPERATOR["password"])


def frontmatter_files() -> list[Path]:
    """Seed files the importer must pick up: every .md under knowledge\\ that starts with a YAML header."""

    return [
        p
        for p in sorted(KNOWLEDGE_DIR.rglob("*.md"))
        if p.read_text(encoding="utf-8-sig").replace("\r\n", "\n").startswith("---\n")
    ]


# --------------------------------------------------------------------------------------------------------
# Data helpers
# --------------------------------------------------------------------------------------------------------
SAMPLE_RESEARCH = {
    "المشروع/الحالة المختصرة": "باحة 1–12؛ منها باحة 8–11 تحت الإنشاء وباحة 12 قيد الترخيص.",
    "دليل النشاط/المشروع الحديث": "مشاريع سكنية متتابعة، وأكثر من موقع قيد التنفيذ هذا العام.",
    "المخاطر/النواقص": "عدد فريق الموقع غير معروف، وصاحب قرار الاستلام غير مؤكد.",
    "الإجراء البيعي المقترح": "مكالمة تعريفية قصيرة، ثم عرض على أحد مشاريعهم.",
    "التصنيف المدقق": "A1 — مطابق جدًا | تواصل فوري",
    "سبب التصنيف المدقق": "أولوية عالية: مشاريع متكررة ومواقع متعددة.",
    "فئة الجهة المدققة": "مطور سكني متكرر جدًا",
}


def create_company(client, name: str = "شركة باحة المشاريع للتطوير العقاري", **extra: Any) -> dict[str, Any]:  # noqa: ANN001
    body = {"name": name, "city": "الرياض", "audit_class": "A1", "research_json": SAMPLE_RESEARCH, **extra}
    r = client.post("/api/companies", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def create_contact(
    client,
    company_id: str | None,
    name: str = "سامي العتيبي",
    phone: str | None = "0559876543",  # noqa: ANN001
    role: str = "مدير المشاريع",
) -> dict[str, Any]:
    body: dict[str, Any] = {"company_id": company_id, "full_name": name, "role": role}
    if phone:
        body["channels"] = [{"value_raw": phone}]
    r = client.post("/api/contacts", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def create_conversation(
    company_id: str | None,
    contact_id: str | None,
    messages: list[tuple[str, str]],
    jid: str = "966559876543@s.whatsapp.net",
    campaign_first: bool = False,
) -> tuple[str, list[str]]:
    """Insert a conversation and its messages (direction, body), oldest first, one minute apart."""

    from datetime import timedelta

    from app.core.time import now_utc
    from app.db.session import write_session
    from app.models.whatsapp import Conversation, Message

    start = now_utc() - timedelta(minutes=len(messages) + 5)
    ids = []
    with write_session() as s:
        conv = Conversation(company_id=company_id, contact_id=contact_id, wa_jid=jid, state="replied")
        s.add(conv)
        s.flush()
        for i, (direction, body) in enumerate(messages):
            m = Message(
                conversation_id=conv.id,
                direction=direction,
                body=body,
                status="delivered",
                occurred_at=start + timedelta(minutes=i),
            )
            s.add(m)
            s.flush()
            ids.append(m.id)
        conv_id = conv.id
    return conv_id, ids


REDIRECT_THREAD = [
    (
        "outbound",
        "السلام عليكم مهندس سامي، معك عبدالله من فريق معمار. هل أنت الشخص المناسب للحديث عن الاستلام؟",
    ),
    ("inbound", "وعليكم السلام، أنا في المبيعات وليس المشاريع."),
    ("inbound", "تواصلوا مع م. خالد مدير المشاريع 0551234567"),
]
