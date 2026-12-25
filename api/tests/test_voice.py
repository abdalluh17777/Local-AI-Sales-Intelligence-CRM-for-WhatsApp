"""Voice (Whisper) with a fake transcriber: /api/voice/transcribe, /api/voice/memo -> call_note
suggestion -> accepted into a call activity, and inbound WhatsApp voice notes (background transcript, search,
triage reads the transcript)."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.*)
from __future__ import annotations

import io
import wave
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from app.ai import hooks as ai_hooks
from app.core.errors import AppError
from app.db.session import SessionLocal
from app.models import Activity, AiJob, AiSuggestion, Attachment, Company, Message, Task
from app.voice import engine, inbound
from app.voice import runtime as voice_runtime
from tests.conftest import err
from tests.fixtures.fake_ollama import (  # noqa: F401
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_settings,
    create_company,
    create_contact,
    fake,
    fake_ollama_server,
)
from tests.fixtures.gateway import (  # noqa: F401
    FakeGatewayClient,
    connected_account,
    fake_gateway,
    post_event,
)

MEMO_TEXT = "اتصلت بالمهندس خالد مدير المشاريع وطلب معاودة الاتصال يوم الأحد، رقمه 0551234567"


class FakeTranscriber:
    def __init__(self, text: str = MEMO_TEXT, error: AppError | None = None) -> None:
        self.text = text
        self.error = error
        self.calls: list[tuple[int, str | None]] = []

    def transcribe(self, data: bytes, language: str | None = None) -> dict[str, Any]:
        self.calls.append((len(data), language))
        if self.error is not None:
            raise self.error
        return {
            "text": self.text,
            "language": language or "ar",
            "duration_s": 4.2,
            "segments": [{"start": 0.0, "end": 4.2, "text": self.text}],
        }

    def status(self) -> dict[str, Any]:
        return {
            "status": "ok",
            "installed": True,
            "model": "fake",
            "model_present": True,
            "loaded": True,
            "device": "cuda",
        }


@pytest.fixture
def transcriber() -> Iterator[FakeTranscriber]:
    fake_t = FakeTranscriber()
    engine.set_transcriber(fake_t)
    yield fake_t
    engine.set_transcriber(None)


def wav_bytes(seconds: float = 1.0) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(b"\x00\x00" * int(16000 * seconds))
    return buf.getvalue()


def test_transcribe_returns_text_and_stores_nothing(ai_admin, transcriber: FakeTranscriber) -> None:  # noqa: ANN001
    r = ai_admin.post("/api/voice/transcribe", files={"file": ("note.ogg", b"OggS-fake", "audio/ogg")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["text"] == MEMO_TEXT and body["language"] == "ar" and body["segments"][0]["end"] == 4.2
    r = ai_admin.post(
        "/api/voice/transcribe",
        files={"file": ("x.bin", b"abc", "application/octet-stream")},
    )
    assert r.status_code == 415 and err(r) == "unsupported_audio"
    r = ai_admin.post(
        "/api/voice/transcribe", files={"file": ("a.wav", wav_bytes(), "audio/wav")}, data={"language": "fr"}
    )
    assert r.status_code == 422 and err(r) == "invalid_language"
    r = ai_admin.post(
        "/api/voice/transcribe", files={"file": ("a.webm", b"x" * 10, "audio/webm")}, data={"language": "en"}
    )
    assert r.status_code == 200 and transcriber.calls[-1] == (10, "en")
    with SessionLocal() as s:
        assert s.scalars(select(Attachment)).all() == []


def test_transcribe_size_limit_and_gpu_only_error(
    ai_admin, transcriber: FakeTranscriber, monkeypatch
) -> None:  # noqa: ANN001
    import app.voice.api as voice_api

    monkeypatch.setattr(voice_api, "MAX_BYTES", 8)
    r = ai_admin.post("/api/voice/transcribe", files={"file": ("a.mp3", b"123456789", "audio/mpeg")})
    assert r.status_code == 413 and err(r) == "too_large"
    monkeypatch.setattr(voice_api, "MAX_BYTES", 25 * 1024 * 1024)
    transcriber.error = engine.unavailable()
    r = ai_admin.post("/api/voice/transcribe", files={"file": ("a.m4a", b"123", "audio/mp4")})
    assert r.status_code == 503 and err(r) == "voice_unavailable"
    assert "كرت الشاشة" in r.json()["error"]["message_ar"]


def test_real_engine_without_the_voice_extra_is_unavailable(monkeypatch) -> None:  # noqa: ANN001
    """The optional ``voice`` extra is not installed: 503 with the fix, never an import error (500)."""

    monkeypatch.setattr(engine, "installed", lambda: False)
    with pytest.raises(AppError) as exc:
        engine.WhisperTranscriber().transcribe(b"RIFF")
    assert exc.value.code == "voice_unavailable" and exc.value.status == 503
    assert exc.value.message_ar == engine.NOT_INSTALLED_AR


def test_real_engine_refuses_the_cpu(monkeypatch) -> None:  # noqa: ANN001
    real = engine.WhisperTranscriber()
    monkeypatch.setattr(engine, "installed", lambda: True)
    monkeypatch.setattr(engine, "model_present", lambda name=engine.MODEL_NAME: True)
    monkeypatch.setattr(engine, "cuda_devices", lambda: 0)
    with pytest.raises(AppError) as exc:
        real.load()
    assert exc.value.code == "voice_unavailable" and exc.value.status == 503
    assert real.loaded is False and real.status()["device"] is None
    monkeypatch.setattr(engine, "installed", lambda: False)
    assert engine.WhisperTranscriber().status()["status"] == "not_installed"


def test_silence_phrases_and_overlong_segments_are_dropped() -> None:
    assert engine.keep_segment("اتصل بي يوم الأحد", 0.0, 3.0, 0.1, -0.3, 5.0)
    assert not engine.keep_segment(" اشتركوا في القناة", 0.0, 29.98, 0.0, -0.2, 2.0)  # measured on the GPU
    assert not engine.keep_segment(" .", 0.0, 2.0, 0.0, -0.6, 2.0)
    assert not engine.keep_segment("Thank you.", 0.0, 1.5, 0.0, -0.2, 2.0)
    assert not engine.keep_segment("كلام طويل", 0.0, 29.9, 0.0, -0.2, 3.0)  # ran past the end of the audio
    assert not engine.keep_segment("همهمة", 0.0, 1.0, 0.9, -1.2, 3.0)  # Whisper's own non-speech score


def test_health_has_a_whisper_component(ai_admin, transcriber: FakeTranscriber) -> None:  # noqa: ANN001
    import time

    for _ in range(40):
        comp = ai_admin.get("/health").json()["components"].get("whisper", {})
        if comp.get("status") not in (None, "checking"):
            break
        time.sleep(0.1)
    assert comp["status"] == "ok" and comp["device"] == "cuda"
    assert ai_admin.get("/api/voice/status").json()["loaded"] is True


def test_memo_creates_a_call_note_suggestion_and_accepting_logs_the_call(
    ai_admin,
    fake: FakeOllama,
    transcriber: FakeTranscriber,  # noqa: ANN001
) -> None:
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    r = ai_admin.post(
        "/api/voice/memo",
        files={"file": ("memo.webm", b"webm-audio-bytes", "audio/webm")},
        data={"company_id": company["id"], "contact_id": contact["id"]},
    )
    assert r.status_code == 201, r.text
    s = r.json()
    assert s["kind"] == "call_note" and s["decision"] == "pending" and s["company_id"] == company["id"]
    payload = s["payload"]
    assert payload["transcript"] == MEMO_TEXT and payload["interaction"]["outcome"] == "callback"
    assert payload["interaction"]["next_action"] == "معاودة الاتصال يوم الأحد"
    with SessionLocal() as db:
        att = db.get(Attachment, payload["attachment_id"])
        assert (
            att.entity_type == "company"
            and att.entity_id == company["id"]
            and att.file_name.endswith(".webm")
        )
        assert db.get(AiJob, s["job_id"]).kind == "call_note_structure"
    assert len(fake.chats("call_note_structure")) == 1
    r = ai_admin.post(f"/api/ai/suggestions/{s['id']}/accept", json={})
    assert r.status_code == 200, r.text
    applied = r.json()["applied"]
    assert applied["activity"]["kind"] == "call" and applied["task"]["id"]
    assert applied["contacts"][0]["status"] == "created"
    with SessionLocal() as db:
        act = db.get(Activity, applied["activity"]["id"])
        assert act.payload_json["source"] == "voice_memo" and act.payload_json["transcript"] == MEMO_TEXT
        assert act.contact_id == contact["id"]
        assert db.get(Company, company["id"]).lifecycle_stage == "contacted"  # lead -> contacted, like a call
        task = db.get(Task, applied["task"]["id"])
        assert task.title == "معاودة الاتصال يوم الأحد" and task.kind == "followup"
        assert db.get(AiSuggestion, s["id"]).decision == "accepted"


def test_memo_validation(ai_admin, transcriber: FakeTranscriber) -> None:  # noqa: ANN001
    r = ai_admin.post(
        "/api/voice/memo", files={"file": ("m.ogg", b"x", "audio/ogg")}, data={"company_id": "nope"}
    )
    assert r.status_code == 404
    company = create_company(ai_admin)
    transcriber.text = "  "
    r = ai_admin.post(
        "/api/voice/memo", files={"file": ("m.ogg", b"x", "audio/ogg")}, data={"company_id": company["id"]}
    )
    assert r.status_code == 422 and err(r) == "empty_transcript"


# --------------------------------------------------------------------------------------------------------
# Inbound WhatsApp voice notes
# --------------------------------------------------------------------------------------------------------
@pytest.fixture
def voice_hooks(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(voice_runtime, "AUTO_HOOKS", True)
    monkeypatch.setattr(engine, "installed", lambda: True)


def _voice_event(ai_admin, account_id: str, path: Path, jid: str, wa_id: str = "VOICE1") -> Any:  # noqa: ANN001
    return post_event(
        ai_admin,
        "message.received",
        {
            "jid": jid,
            "wa_message_id": wa_id,
            "text": None,
            "timestamp": 1790000000,
            "push_name": "خالد",
            "media": {"kind": "audio", "mime": "audio/ogg; codecs=opus", "path": str(path), "ptt": True},
        },
        account_id,
    )


def test_inbound_voice_note_is_transcribed_indexed_and_triaged(
    ai_admin,
    ai_settings,
    fake: FakeOllama,
    transcriber: FakeTranscriber,
    voice_hooks,  # noqa: ANN001
) -> None:
    transcriber.text = "تواصلوا مع م. خالد مدير المشاريع 0551234567"
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"], phone="0559876543")
    account_id = connected_account()
    media_dir = Path(ai_settings.gateway_media_dir) / account_id
    media_dir.mkdir(parents=True, exist_ok=True)
    note = media_dir / "VOICE1.ogg"
    note.write_bytes(b"OggS voice note")
    r = _voice_event(ai_admin, account_id, note, "966559876543@s.whatsapp.net")
    assert r.status_code == 200, r.text
    ai_admin.portal.call(inbound.drain)
    ai_admin.portal.call(ai_hooks.drain)
    with SessionLocal() as s:
        msg = s.scalars(select(Message).where(Message.wa_message_id == "VOICE1")).one()
        assert msg.raw_json["transcript"] == transcriber.text and msg.raw_json["transcript_language"] == "ar"
        conv_id = msg.conversation_id
    assert transcriber.calls == [(len(b"OggS voice note"), None)]
    found = ai_admin.get("/api/search", params={"q": "مدير المشاريع"}).json()
    assert any(m["id"] == msg.id for m in found.get("messages", [])), found
    detail = ai_admin.get(f"/api/conversations/{conv_id}").json()
    m = detail["messages"][-1]
    assert m["transcript"] == transcriber.text and m["media_url"] == f"/api/messages/{msg.id}/media"
    # the triage ran once, after the transcript, and read it as the message text
    chats = fake.chats("reply_triage")
    assert len(chats) == 1
    assert "تواصلوا مع م. خالد" in chats[0]["messages"][-1]["content"]
    with SessionLocal() as s:
        kinds = sorted(
            x.kind for x in s.scalars(select(AiSuggestion).where(AiSuggestion.conversation_id == conv_id))
        )
        assert "contact" in kinds and contact["id"]


def test_voice_note_outside_the_media_folders_is_not_read(
    ai_admin,
    ai_settings,
    tmp_path,
    transcriber: FakeTranscriber,
    voice_hooks,  # noqa: ANN001
) -> None:
    account_id = connected_account()
    outside = tmp_path / "elsewhere.ogg"
    outside.write_bytes(b"secret")
    r = _voice_event(ai_admin, account_id, outside, "966551110000@s.whatsapp.net", wa_id="VOICE2")
    assert r.status_code == 200
    ai_admin.portal.call(inbound.drain)
    with SessionLocal() as s:
        msg = s.scalars(select(Message).where(Message.wa_message_id == "VOICE2")).one()
        assert msg.raw_json["transcript_error"] == "file_missing" and "transcript" not in msg.raw_json
    assert transcriber.calls == []
    r = ai_admin.get(f"/api/messages/{msg.id}/media")
    assert r.status_code == 404 and err(r) == "file_missing"


def test_hook_is_quiet_when_disabled(ai_admin, transcriber: FakeTranscriber) -> None:  # noqa: ANN001
    voice_runtime.AUTO_HOOKS = None
    try:
        assert voice_runtime.hooks_active() is False  # pytest: other packages' tests never reach the GPU
    finally:
        voice_runtime.AUTO_HOOKS = None
