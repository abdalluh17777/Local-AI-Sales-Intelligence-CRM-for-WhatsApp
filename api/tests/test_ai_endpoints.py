"""authentication of every AI route, the admin job list with latency statistics, and the daily digest
cache."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from tests.conftest import err
from tests.fixtures.fake_ollama import (  # noqa: F401
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_operator,
    ai_settings,
    fake,
    fake_ollama_server,
)

POSTS = [
    ("/api/ai/proofread", {"text": "شكرا"}),
    ("/api/ai/opening-drafts", {"company_id": "x"}),
    ("/api/ai/hook", {"company_id": "x"}),
    ("/api/ai/triage", {"conversation_id": "x"}),
    ("/api/ai/extract-contacts", {"text": "خالد 0551234567"}),
    ("/api/ai/thread-summary", {"conversation_id": "x"}),
    ("/api/ai/template-variants", {"body": "نص"}),
    ("/api/ai/objection", {"question": "هل يوجد تطبيق؟"}),
    ("/api/ai/shift-summary", {"shift_id": "x"}),
    ("/api/ai/call-notes", {"transcript": "مكالمة قصيرة"}),
    ("/api/ai/suggestions/x/accept", {}),
    ("/api/ai/suggestions/x/reject", {}),
    ("/api/memory", {"kind": "faq", "title": "t", "body_md": "b"}),
    ("/api/memory/ask", {"question": "سؤال"}),
    ("/api/memory/reload", {}),
]
GETS = [
    "/api/ai/digest",
    "/api/ai/jobs",
    "/api/ai/status",
    "/api/ai/suggestions",
    "/api/memory",
    "/api/memory/bundle",
    "/api/companies/x/memory",
]


def test_every_ai_route_requires_a_session(ai_client, fake: FakeOllama) -> None:  # noqa: ANN001
    for path, body in POSTS:
        r = ai_client.post(path, json=body)
        assert r.status_code == 401 and err(r) == "auth_required", path
    for path in GETS:
        r = ai_client.get(path)
        assert r.status_code == 401, path
    assert fake.chats() == []


def test_job_list_is_admin_only_and_has_latency_stats(ai_admin, ai_operator, fake: FakeOllama) -> None:  # noqa: ANN001
    for _ in range(3):
        assert ai_operator.post("/api/ai/proofread", json={"text": "شكرا"}).status_code == 200
    fake.error = "oom"
    assert ai_operator.post("/api/ai/proofread", json={"text": "شكرا"}).status_code == 503
    r = ai_operator.get("/api/ai/jobs")
    assert r.status_code == 403 and err(r) == "forbidden"
    body = ai_admin.get("/api/ai/jobs", params={"kind": "proofread", "limit": 10}).json()
    assert len(body["items"]) == 4 and body["items"][0]["status"] == "failed"
    stats = body["stats"]["proofread"]
    assert stats["count"] == 4 and stats["done"] == 3 and stats["failed"] == 1
    assert stats["p50_ms"] is not None and stats["p95_ms"] >= stats["p50_ms"]
    job_id = body["items"][-1]["id"]
    detail = ai_admin.get(f"/api/ai/jobs/{job_id}").json()
    assert detail["output_json"]["result"]["corrected_text"] == "شكرًا"
    assert ai_operator.get(f"/api/ai/jobs/{job_id}").status_code == 403
    status = ai_operator.get("/api/ai/status").json()
    assert status["latency"]["proofread"]["done"] == 3


def test_daily_digest_is_cached_per_user_and_day(ai_admin, ai_operator, fake: FakeOllama) -> None:  # noqa: ANN001
    first = ai_admin.get("/api/ai/digest")
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["cached"] is False and "ابدأ بـ" in body["digest_md"]
    data = fake.chats("daily_digest")[-1]["messages"][1]["content"]
    assert "<<<DIGEST DATA" in data and "ردود تنتظر: 0" in data
    again = ai_admin.get("/api/ai/digest").json()
    assert again["cached"] is True and again["job"]["id"] == body["job"]["id"]
    assert len(fake.chats("daily_digest")) == 1
    assert ai_operator.get("/api/ai/digest").json()["cached"] is False  # per user
    fresh = ai_admin.get("/api/ai/digest", params={"refresh": True}).json()
    assert fresh["cached"] is False and len(fake.chats("daily_digest")) == 3


@pytest.mark.parametrize("job", ["reply_triage", "objection_answer", "opening_drafts"])
def test_bundle_preview(ai_admin, fake: FakeOllama, job: str) -> None:  # noqa: ANN001
    r = ai_admin.get("/api/memory/bundle", params={"job": job, "question": "كم السعر؟", "budget": 4000})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["tokens"] <= 4050 and body["manifest"] and "pricing" in body["wanted_tags"]
    assert ai_admin.get("/api/memory/bundle", params={"job": "nope"}).status_code == 404


def test_unauthenticated_client_cannot_read_suggestions(ai_app, fake: FakeOllama) -> None:  # noqa: ANN001
    with TestClient(ai_app) as c:
        assert c.get("/api/ai/suggestions/x").status_code == 401
