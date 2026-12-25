"""the Ollama client (options, retries, Arabic error mapping, GPU status) and the health component."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

import asyncio
import time

import pytest

from app.ai.llm import LLM, ModelError, ModelOutputError, describe_status
from app.ai.validation import format_schema
from tests.fixtures.fake_ollama import (  # noqa: F401
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_settings,
    fake,
    fake_ollama_server,
)

SCHEMA = {
    "type": "object",
    "properties": {
        "corrected_text": {"type": "string", "maxLength": 50},
        "changes": {"type": "array", "items": {"type": "object"}},
        "tone_flags": {"type": "array", "items": {"type": "string"}},
        "structure_ok": {"type": "boolean"},
    },
    "required": ["corrected_text", "changes", "tone_flags", "structure_ok"],
}
MESSAGES = [
    {"role": "system", "content": "[job:proofread v1]\nrules"},
    {"role": "user", "content": "<<<TEXT\nشكرا لكم\nTEXT>>>"},
]


def run(coro):  # noqa: ANN001, ANN201
    return asyncio.run(coro)


def test_json_chat_sends_schema_temperature_only_and_no_num_ctx(fake: FakeOllama) -> None:
    data = run(LLM(fake.url, "crm-assistant").json_chat(MESSAGES, SCHEMA, temperature=0.2))
    assert data["corrected_text"] == "شكرًا لكم"
    body = fake.chats()[-1]
    assert body["format"] == SCHEMA and body["stream"] is False and body["think"] is False
    assert body["options"] == {"temperature": 0.2}
    assert "num_ctx" not in str(body["options"]) and body["model"] == "crm-assistant"


def test_json_chat_retries_invalid_json_once(fake: FakeOllama) -> None:
    fake.invalid_once.add("proofread")
    res = run(LLM(fake.url, "crm-assistant").json_chat_ex(MESSAGES, SCHEMA, retries=2))
    assert res.attempts == 2 and res.data["structure_ok"] is True
    assert res.invalid_raw == ["{not json"] and res.tokens_out > 0
    assert len(fake.chats()) == 2


def test_json_chat_invalid_twice_raises_arabic_error(fake: FakeOllama) -> None:
    fake.invalid_always.add("proofread")
    with pytest.raises(ModelOutputError) as exc:
        run(LLM(fake.url, "crm-assistant").json_chat(MESSAGES, SCHEMA))
    assert exc.value.code == "model_invalid_output" and exc.value.status == 502
    assert "غير صالح" in exc.value.message_ar


def test_ollama_down_maps_to_model_unavailable() -> None:
    with pytest.raises(ModelError) as exc:
        run(LLM("http://127.0.0.1:9", "crm-assistant").json_chat(MESSAGES, SCHEMA))
    err = exc.value
    assert err.code == "model_unavailable" and err.status == 503 and err.reason == "ollama_down"
    assert err.message_ar.startswith("النموذج غير متاح")


@pytest.mark.parametrize(
    "mode, reason, words", [("oom", "gpu_memory", "كرت الشاشة"), ("not_found", "model_missing", "غير مثبت")]
)
def test_model_errors_are_explained_in_arabic(fake: FakeOllama, mode: str, reason: str, words: str) -> None:
    fake.error = mode
    with pytest.raises(ModelError) as exc:
        run(LLM(fake.url, "crm-assistant").json_chat(MESSAGES, SCHEMA))
    assert exc.value.reason == reason and words in exc.value.message_ar and exc.value.status == 503


def test_stream_chat_yields_text_and_passes_temperature(fake: FakeOllama) -> None:
    async def collect() -> str:
        out = []
        async for chunk in LLM(fake.url, "crm-assistant").stream_chat(MESSAGES, temperature=0.7):
            out.append(chunk)
        return "".join(out)

    text = run(collect())
    assert "شكرًا لكم" in text
    body = fake.chats()[-1]
    assert body["stream"] is True and body["options"] == {"temperature": 0.7} and body["think"] is False


def test_status_reports_gpu_share_and_warning(fake: FakeOllama) -> None:
    llm = LLM(fake.url, "crm-assistant")
    st = run(llm.status())
    assert st["status"] == "ok" and st["installed"] and st["loaded"] and st["gpu_percent"] == 100.0
    assert st["vram_gb"] == 7.0 and st["ollama"] == "0.0.0-fake" and st["context_length"] == 16384
    fake.gpu_percent = 80.0
    st = run(llm.status())
    assert st["status"] == "degraded" and st["gpu_percent"] == 80.0 and "80.0%" in st["warning_ar"]
    fake.loaded = False
    st = run(llm.status())
    assert st["status"] == "ok" and st["loaded"] is False and "غير محمّل" in st["message_ar"]
    fake.installed = False
    assert run(llm.status())["status"] == "error"
    assert run(LLM("http://127.0.0.1:9", "crm-assistant").status())["status"] == "unreachable"


def test_describe_status_vocabulary() -> None:
    assert (
        describe_status({"reachable": True, "installed": True, "loaded": True, "gpu_percent": 99.5})["status"]
        == "degraded"
    )


def test_format_schema_drops_length_limits() -> None:
    fmt = format_schema(SCHEMA)
    assert "maxLength" not in str(fmt) and fmt["required"] == SCHEMA["required"]


def test_health_component_is_registered_cached_and_fast(ai_client, fake: FakeOllama) -> None:  # noqa: ANN001
    body = ai_client.get("/health").json()
    for _ in range(20):
        if body["components"].get("ollama", {}).get("status") not in (None, "checking"):
            break
        time.sleep(0.05)
        body = ai_client.get("/health").json()
    comp = body["components"]["ollama"]
    assert comp["status"] == "ok" and comp["gpu_percent"] == 100.0 and comp["model"] == "crm-assistant"
    started = time.perf_counter()
    ai_client.get("/api/health")
    assert time.perf_counter() - started < 0.5


def test_ai_status_endpoint(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    fake.gpu_percent = 90.0
    r = ai_admin.get("/api/ai/status")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["enabled"] is True and body["model"] == "crm-assistant" and body["auto_hooks"] is True
    assert body["ollama"]["status"] == "degraded" and "warning_ar" in body["ollama"]
    assert set(body["prompt_versions"]) == {
        "proofread",
        "hook_sentence",
        "opening_drafts",
        "reply_triage",
        "contact_extract",
        "thread_summary",
        "template_variants",
        "objection_answer",
        "shift_summary",
        "daily_digest",
        "call_note_structure",
        "email_draft",
    }
    # _system v3 (claims); reply_triage v4 (October 2026: reply count by intent, greeting, sender)
    assert body["prompt_versions"]["reply_triage"] == "reply_triage@4/s3"


def test_job_schemas_are_grammar_friendly() -> None:
    """Ollama 0.35 did not enforce a schema with nullable unions (seen on the GPU smoke): keep every job
    schema free of type lists and null, and every object strict about its required keys."""

    import json

    from app.ai.jobs import JOBS
    from app.ai.jobs.base import SCHEMAS_DIR

    def walk(node: object, path: str) -> None:
        if isinstance(node, dict):
            assert not isinstance(node.get("type"), list), path
            assert None not in (node.get("enum") or []), path
            if node.get("type") == "object":
                assert set(node.get("required", [])) == set(node.get("properties", {})), path
            for k, v in node.items():
                walk(v, f"{path}.{k}")
        elif isinstance(node, list):
            for i, v in enumerate(node):
                walk(v, f"{path}[{i}]")

    names = {p.stem for p in SCHEMAS_DIR.glob("*.json")}
    assert names == set(JOBS)
    for name in names:
        walk(json.loads((SCHEMAS_DIR / f"{name}.json").read_text(encoding="utf-8")), name)
