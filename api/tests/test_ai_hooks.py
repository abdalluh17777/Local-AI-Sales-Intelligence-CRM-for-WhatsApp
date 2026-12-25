"""the hooks for the WhatsApp package: registration (tolerant of a missing ``app.wa``), background
inbound
triage, the cached campaign hook writer and the proofreader."""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

import asyncio
import sys
import types
from typing import Any

import pytest
from sqlalchemy import func, select

from app.ai import hooks, runtime
from app.ai.jobs import runner
from app.db.session import SessionLocal
from app.models.ai import AiJob, AiSuggestion
from app.models.companies import Company
from app.models.system import Notification
from app.models.whatsapp import Conversation, Message
from app.voice import inbound
from tests.fixtures.fake_ollama import (  # noqa: F401
    REDIRECT_THREAD,
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_settings,
    create_company,
    create_contact,
    create_conversation,
    fake,
    fake_ollama_server,
)


def test_registration_tolerates_a_missing_wa_package(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "app.wa", None)  # import of app.wa raises ImportError
    assert hooks.register_wa_hooks() == {}


def test_registration_with_a_wa_hooks_module(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: dict[str, Any] = {}
    fake_hooks = types.ModuleType("app.wa.hooks")
    fake_hooks.register_inbound_hook = lambda fn: calls.setdefault("inbound", fn)  # type: ignore[attr-defined]
    fake_hooks.register_hook_writer = lambda fn: calls.setdefault("writer", fn)  # type: ignore[attr-defined]
    package = types.ModuleType("app.wa")
    package.hooks = fake_hooks  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "app.wa", package)
    monkeypatch.setitem(sys.modules, "app.wa.hooks", fake_hooks)
    result = hooks.register_wa_hooks()
    assert result == {
        "register_inbound_hook": True,
        "register_hook_writer": True,
        "register_proofreader": False,
    }
    assert calls == {"inbound": hooks.triage_inbound, "writer": hooks.hook_sentence_detail}


def test_real_wa_hooks_receive_the_ai_hooks(ai_client) -> None:  # noqa: ANN001
    wa_hooks = pytest.importorskip("app.wa.hooks")
    assert hooks.triage_inbound in getattr(wa_hooks, "_inbound_hooks", [hooks.triage_inbound])
    if hasattr(wa_hooks, "has_hook_writer"):
        assert wa_hooks.has_hook_writer() and wa_hooks.has_proofreader()


def _objects(conv_id: str, msg_id: str) -> tuple[Any, Conversation, Message]:
    s = SessionLocal()
    return s, s.get(Conversation, conv_id), s.get(Message, msg_id)


def test_inbound_triage_runs_in_the_background(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company = create_company(ai_admin)
    contact = create_contact(ai_admin, company["id"])
    conv_id, msg_ids = create_conversation(company["id"], contact["id"], REDIRECT_THREAD)
    s, conv, msg = _objects(conv_id, msg_ids[-1])
    try:
        ai_admin.portal.call(hooks.triage_inbound, s, conv, msg)
        ai_admin.portal.call(hooks.drain)
        ai_admin.portal.call(hooks.triage_inbound, s, conv, msg)  # the same message twice: ignored
        _, _, outbound = _objects(conv_id, msg_ids[0])
        ai_admin.portal.call(hooks.triage_inbound, s, conv, outbound)  # our own message: ignored
        ai_admin.portal.call(hooks.drain)
    finally:
        s.close()
    assert len(fake.chats("reply_triage")) == 1
    with SessionLocal() as db:
        assert db.get(Conversation, conv_id).ai_intent_latest == "redirect_to"
        kinds = sorted(
            x.kind for x in db.scalars(select(AiSuggestion).where(AiSuggestion.conversation_id == conv_id))
        )
        assert kinds == ["contact", "reply", "reply", "update"]  # a redirect: two replies, not three
        note = db.scalars(select(Notification).where(Notification.kind == "ai.suggestions")).one()
        assert note.title == "اقتراحات جاهزة" and note.link == f"/inbox/{conv_id}" and "أحالنا" in note.body
        job = db.scalars(select(AiJob).where(AiJob.kind == "reply_triage")).one()
        assert job.created_by is None and job.input_ref_json["refs"]["message_id"] == msg_ids[-1]


def test_inbound_triage_through_the_wa_package(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    wa_hooks = pytest.importorskip("app.wa.hooks")
    if not hasattr(wa_hooks, "run_inbound_hooks"):
        pytest.skip("app.wa.hooks has no run_inbound_hooks")
    conv_id, msg_ids = create_conversation(None, None, REDIRECT_THREAD)
    s, conv, msg = _objects(conv_id, msg_ids[-1])
    try:
        ai_admin.portal.call(wa_hooks.run_inbound_hooks, s, conv, msg)
        s.commit()
        ai_admin.portal.call(hooks.drain)
    finally:
        s.close()
    with SessionLocal() as db:
        assert db.get(Conversation, conv_id).ai_intent_latest == "redirect_to"


def test_hooks_stay_quiet_in_other_packages_tests(ai_admin, fake: FakeOllama, monkeypatch) -> None:  # noqa: ANN001
    monkeypatch.setattr(runtime, "AUTO_HOOKS", None)
    assert runtime.hooks_active() is False  # PYTEST_CURRENT_TEST is set
    conv_id, msg_ids = create_conversation(None, None, REDIRECT_THREAD)
    s, conv, msg = _objects(conv_id, msg_ids[-1])
    try:
        ai_admin.portal.call(hooks.triage_inbound, s, conv, msg)
        ai_admin.portal.call(hooks.drain)
        assert ai_admin.portal.call(hooks.proofread_text, s, "شكرا", []) is None
    finally:
        s.close()
    assert fake.chats() == []


def test_auto_triage_respects_ai_enabled(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    ai_admin.put("/api/settings/ai", json={"value": {"enabled": False}})
    conv_id, msg_ids = create_conversation(None, None, REDIRECT_THREAD)
    s, conv, msg = _objects(conv_id, msg_ids[-1])
    try:
        ai_admin.portal.call(hooks.triage_inbound, s, conv, msg)
        ai_admin.portal.call(hooks.drain)
    finally:
        s.close()
    assert fake.chats() == []


def test_hook_writer_is_cached_per_day_and_never_raises(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    company_id = create_company(ai_admin)["id"]
    s = SessionLocal()
    try:
        company = s.get(Company, company_id)
        first = ai_admin.portal.call(hooks.write_hook_sentence, s, company, None, {})
        second = ai_admin.portal.call(hooks.write_hook_sentence, s, company, None, {})
        ai_admin.portal.call(hooks.drain)
        assert first == second and first.startswith("لاحظت أن مشروعكم باحة")
        assert len(fake.chats("hook_sentence")) == 1
        hooks._hook_cache.clear()  # a restart: the day's ai_jobs row is the cache
        s.commit()  # a new request session sees the deferred write
        assert ai_admin.portal.call(hooks.write_hook_sentence, s, company, None, {}) == first
        assert len(fake.chats("hook_sentence")) == 1
        other = Company(name="شركة أخرى", name_normalized="شركه اخري", lifecycle_stage="lead")
        s.add(other)
        s.commit()
        fake.error = "oom"
        assert ai_admin.portal.call(hooks.write_hook_sentence, s, other, None, {}) is None
        assert ai_admin.portal.call(hooks.write_hook_sentence, s, None, None, {}) is None
        ai_admin.portal.call(hooks.drain)
    finally:
        s.close()
    with SessionLocal() as db:
        statuses = sorted(db.scalars(select(AiJob.status).where(AiJob.kind == "hook_sentence")))
        assert statuses == ["done", "failed"]
        assert db.scalar(select(func.count(AiSuggestion.id))) == 0  # campaign hooks are not suggestions


def test_proofreader_hook(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    text = "السلام عليكم {{contact.full_name}}، شكرا لوقتك."
    s = SessionLocal()
    try:
        out = ai_admin.portal.call(hooks.proofread_text, s, text, ["{{contact.full_name}}"])
        assert out["corrected_text"] == "السلام عليكم {{contact.full_name}}، شكرًا لوقتك."
        assert out["changes"] and out["tone_flags"] == [] and "job_id" in out
        fake.drop_placeholder = True
        out = ai_admin.portal.call(hooks.proofread_text, s, text, ["{{contact.full_name}}"])
        assert out["corrected_text"] == text and "placeholders_lost" in out["flags"]
        fake.error = "oom"
        assert ai_admin.portal.call(hooks.proofread_text, s, text, []) is None
        ai_admin.portal.call(hooks.drain)
    finally:
        s.close()


@pytest.mark.parametrize(
    ("module", "name", "drain"),
    [(hooks, "_tasks", "drain"), (runner, "_background", "drain_background"), (inbound, "_tasks", "drain")],
)
async def test_drain_lets_a_task_that_just_finished_leave_the_set(
    monkeypatch: pytest.MonkeyPatch, module: types.ModuleType, name: str, drain: str
) -> None:
    """``gather`` returns at once for finished tasks, so a loop around it must yield or it spins for ever."""

    gather, calls = asyncio.gather, 0

    def counted(*tasks: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        assert calls < 20, "drain() is spinning without yielding to the event loop"
        return gather(*tasks, **kwargs)

    pending: set[asyncio.Task[Any]] = set()
    monkeypatch.setattr(module, name, pending)
    task = asyncio.create_task(asyncio.sleep(0))
    await task
    pending.add(task)
    task.add_done_callback(pending.discard)  # finished, but its callback has not run yet
    monkeypatch.setattr(asyncio, "gather", counted)
    await getattr(module, drain)()
    assert not pending
