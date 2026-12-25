"""The model keeper (``app.ai.keeper``): the model is loaded on the GPU when the API starts and kept there.

Against the fake Ollama (``tests/fixtures/fake_ollama.py``): the warm-up is Ollama's documented load call
(``POST /api/generate {"model", "prompt": "", "keep_alive": "1h"}``) made in the background at startup; a
keep-alive ping follows every ``PING_SECONDS``; an unloaded model is loaded again; ``ai.enabled`` /
``ai.keep_loaded`` false stop it; a failed load is an ``error`` with the Arabic reason (never a CPU fallback);
Ollama down is retried with backoff and logged once; shutdown stops it; every ``llm.py`` call carries
``keep_alive``. The keeper is off under the test settings unless a test turns it on (``keeper.ACTIVE``).
"""

# ruff: noqa: F811  (pytest fixtures imported from tests.fixtures.fake_ollama)
from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.ai import keeper as keeper_mod
from app.ai.llm import KEEP_ALIVE, LLM, describe_status
from tests.conftest import bootstrap, make_settings
from tests.fixtures.fake_ollama import (  # noqa: F401
    FakeOllama,
    ai_admin,
    ai_app,
    ai_client,
    ai_settings,
    fake,
    fake_ollama_server,
)

LOAD_BODY = {"model": "crm-assistant", "prompt": "", "keep_alive": "1h", "stream": False}
MESSAGES = [
    {"role": "system", "content": "[job:proofread v1]\nrules"},
    {"role": "user", "content": "<<<TEXT\nشكرا لكم\nTEXT>>>"},
]
SCHEMA = {"type": "object", "properties": {"corrected_text": {"type": "string"}}}


def wait_until(fn: Callable[[], Any], timeout: float = 6.0, step: float = 0.02, what: str = "") -> Any:
    deadline = time.monotonic() + timeout
    while True:
        value = fn()
        if value:
            return value
        if time.monotonic() > deadline:
            raise AssertionError(f"timed out waiting for {what or fn}")
        time.sleep(step)


def public(body: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in body.items() if not k.startswith("_")}


@pytest.fixture
def keep(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    """Keeper on (it is off under the test settings) with short intervals."""

    monkeypatch.setattr(keeper_mod, "ACTIVE", True)
    monkeypatch.setattr(keeper_mod, "WATCH_SECONDS", 0.05)
    monkeypatch.setattr(keeper_mod, "PING_SECONDS", 3600.0)
    monkeypatch.setattr(keeper_mod, "BACKOFF_START_SECONDS", 0.05)
    monkeypatch.setattr(keeper_mod, "BACKOFF_MAX_SECONDS", 0.2)
    return keeper_mod


@contextmanager
def running(app: FastAPI) -> Iterator[TestClient]:
    from app.core.config import Settings, set_settings

    try:
        with TestClient(app) as c:
            bootstrap(c)
            yield c
    finally:
        set_settings(Settings())


def ai_status(client: TestClient) -> dict[str, Any]:
    r = client.get("/api/ai/status")
    assert r.status_code == 200, r.text
    return r.json()


def ollama(client: TestClient) -> dict[str, Any]:
    return ai_status(client)["ollama"]


def set_ai(client: TestClient, **value: Any) -> None:
    r = client.put("/api/settings/ai", json={"value": value})
    assert r.status_code == 200, r.text


def store_ai_setting(**value: Any) -> None:
    """Write the ``ai`` setting row before the app starts (its seed never overwrites an existing row)."""

    from sqlalchemy import select

    from app.db.session import write_session
    from app.models.system import Setting
    from app.schemas.settings import AiSettings

    with write_session() as s:
        row = s.scalar(select(Setting).where(Setting.key == "ai"))
        data = {**AiSettings().model_dump(), **value}
        if row is None:
            s.add(Setting(key="ai", value_json=data))
        else:
            row.value_json = data


# --------------------------------------------------------------------------------------------------------
# Warm-up, status, cadence
# --------------------------------------------------------------------------------------------------------
def test_keeper_is_off_under_the_test_settings(fake: FakeOllama, ai_app: FastAPI) -> None:
    fake.loaded = False
    with running(ai_app) as c:
        time.sleep(0.3)
        assert fake.loads() == []
        assert keeper_mod.keeper.state.running is False
        o = ollama(c)
        assert o["loaded"] is False and o["keep_loaded"] is False and o["loading"] is False


def test_warm_up_at_startup_loads_the_model_with_keep_alive(
    keep: ModuleType, fake: FakeOllama, ai_app: FastAPI
) -> None:
    fake.loaded = False
    with running(ai_app) as c:
        wait_until(fake.loads, what="the load call")
        assert public(fake.loads()[0]) == LOAD_BODY
        o = wait_until(lambda: (st := ollama(c))["loaded"] and st, what="loaded")
        assert o["status"] == "ok" and o["loading"] is False and o["keep_loaded"] is True
        assert o["gpu_percent"] == 100.0 and o["message_ar"] == "النموذج محمّل على كرت الشاشة (100 %)"
        assert o["warmed_at"] and o["last_ping_at"]
        k = ai_status(c)["keeper"]
        assert k["keep_loaded"] is True and k["running"] is True and k["loading"] is False
        assert datetime.fromisoformat(k["warmed_at"]) == datetime.fromisoformat(o["warmed_at"])
        assert k["keep_alive"] == "1h" and k["error"] is None
        assert k["ping_seconds"] == keeper_mod.PING_SECONDS and k["load_seconds"] is not None
        # the shared server's settings are untouched: no other call than the load/keep-alive one
        assert {r["_path"] for r in fake.requests if "_path" in r and r.get("model")} <= {"/api/generate"}


def test_startup_never_waits_for_the_load_and_loading_is_reported(
    keep: ModuleType,
    fake: FakeOllama,
    ai_app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.core import health

    monkeypatch.setattr(health, "CACHE_TTL_SECONDS", 0.05)
    fake.loaded = False
    fake.load_gate = threading.Event()
    with running(ai_app) as c:
        assert fake.loaded is False  # the app answered while the model was still loading
        o = wait_until(lambda: (st := ollama(c))["loading"] and st, what="loading")
        assert o["status"] == "ok" and o["loaded"] is False
        assert o["message_ar"] == keeper_mod.LOADING_AR == "جارٍ تحميل النموذج على كرت الشاشة…"
        comp = wait_until(
            lambda: (h := c.get("/health").json()["components"].get("ollama", {})).get("loading") and h,
            what="/health loading",
        )
        assert comp["status"] == "ok" and comp["message_ar"] == keeper_mod.LOADING_AR
        fake.load_gate.set()
        wait_until(lambda: ollama(c)["loaded"], what="loaded")
        comp = wait_until(
            lambda: (h := c.get("/health").json()["components"]["ollama"]).get("loaded") and h,
            what="/health loaded",
        )
        assert comp["loading"] is False and comp["warmed_at"] and comp["last_ping_at"]
        assert comp["keep_loaded"] is True and "(100 %)" in comp["message_ar"]


def test_keep_alive_ping_cadence(
    keep: ModuleType, fake: FakeOllama, ai_app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake.loaded = False
    with running(ai_app) as c:
        wait_until(lambda: ollama(c)["loaded"], what="loaded")
        warmed = ollama(c)["warmed_at"]
        first_ping = ollama(c)["last_ping_at"]
        monkeypatch.setattr(keeper_mod, "PING_SECONDS", 0.25)
        wait_until(lambda: len(fake.loads()) >= 4, what="4 load calls")
        loads = fake.loads()
        assert all(public(r) == LOAD_BODY for r in loads)
        gaps = [b["_at"] - a["_at"] for a, b in zip(loads[1:], loads[2:], strict=False)]
        assert all(0.2 <= g <= 2.0 for g in gaps), gaps  # once per PING_SECONDS, not every watch
        o = ollama(c)
        assert o["warmed_at"] == warmed and o["last_ping_at"] > first_ping  # pings, no reload


def test_a_model_unloaded_meanwhile_is_loaded_again(
    keep: ModuleType, fake: FakeOllama, ai_app: FastAPI
) -> None:
    fake.loaded = False
    with running(ai_app) as c:
        wait_until(lambda: ollama(c)["loaded"], what="loaded")
        warmed = ollama(c)["warmed_at"]
        fake.loaded = False  # e.g. `ollama stop crm-assistant`, or the runner crashed
        wait_until(lambda: len(fake.loads()) == 2, what="the reload")
        o = wait_until(lambda: (st := ollama(c))["loaded"] and st, what="loaded again")
        assert o["warmed_at"] > warmed


def test_already_loaded_model_is_pinged_not_reported_as_loading(
    keep: ModuleType, fake: FakeOllama, ai_app: FastAPI
) -> None:
    fake.loaded = True  # left loaded by another app or by the previous CRM run
    with running(ai_app) as c:
        wait_until(fake.loads, what="the keep-alive call")
        assert public(fake.loads()[0]) == LOAD_BODY
        # a slow machine may first answer with the interim "still checking" status, so wait for the real one
        o = wait_until(lambda: (st := ollama(c))["last_ping_at"] and st["loaded"] and st, what="pinged")
        assert o["loading"] is False and o["warmed_at"]


# --------------------------------------------------------------------------------------------------------
# Settings: ai.enabled / ai.keep_loaded
# --------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("field", ["enabled", "keep_loaded"])
def test_off_in_settings_at_startup_means_no_warm_up(
    keep: ModuleType, fake: FakeOllama, ai_app: FastAPI, field: str
) -> None:
    fake.loaded = False
    store_ai_setting(**{field: False})
    with running(ai_app) as c:
        time.sleep(0.4)  # several watch periods
        assert fake.loads() == []
        o = ollama(c)
        assert o["loaded"] is False and o["loading"] is False and o["keep_loaded"] is False
        assert ai_status(c)["keeper"]["keep_loaded"] is False
        if field == "enabled":
            assert o["enabled"] is False


@pytest.mark.parametrize("field", ["enabled", "keep_loaded"])
def test_turning_it_off_stops_the_pings_and_on_again_resumes(
    keep: ModuleType,
    fake: FakeOllama,
    ai_app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    field: str,
) -> None:
    fake.loaded = False
    with running(ai_app) as c:
        wait_until(lambda: ollama(c)["loaded"], what="loaded")
        monkeypatch.setattr(keeper_mod, "PING_SECONDS", 0.1)
        set_ai(c, **{field: False})
        wait_until(lambda: ollama(c)["keep_loaded"] is False, what="keeper off")
        count = len(fake.loads())
        time.sleep(0.5)
        assert len(fake.loads()) == count  # no pings: the model unloads when its keep-alive runs out
        set_ai(c, **{field: True})
        wait_until(lambda: len(fake.loads()) > count, what="pings again")
        assert ollama(c)["keep_loaded"] is True


# --------------------------------------------------------------------------------------------------------
# Failures
# --------------------------------------------------------------------------------------------------------
def test_load_error_surfaces_in_status_and_recovers(
    keep: ModuleType, fake: FakeOllama, ai_app: FastAPI
) -> None:
    fake.loaded = False
    fake.error = "oom"  # num_gpu 999: Ollama refuses instead of spilling to the CPU
    with running(ai_app) as c:
        o = wait_until(lambda: (st := ollama(c))["status"] == "error" and st, what="error status")
        assert o["loaded"] is False and o["loading"] is False and o["load_error"] == "gpu_memory"
        assert o["message_ar"].startswith("تعذر التحميل: ") and "كرت الشاشة" in o["message_ar"]
        assert "النموذج غير متاح" not in o["message_ar"]
        assert ai_status(c)["keeper"]["error"] == "gpu_memory"
        wait_until(lambda: len(fake.loads()) >= 3, what="retries")  # backoff, not a single attempt
        assert not fake.chats()  # nothing else was tried (no CPU fallback, no generation)
        fake.error = None
        o = wait_until(lambda: (st := ollama(c))["loaded"] and st, what="recovered")
        assert o["status"] == "ok" and "load_error" not in o and "(100 %)" in o["message_ar"]


def test_ollama_down_is_retried_with_backoff_and_logged_once(
    keep: ModuleType,
    tmp_path: Path,
    template_db: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import shutil

    from app.main import create_app

    warnings: list[str] = []
    monkeypatch.setattr(keeper_mod.log, "warning", lambda msg, *a, **k: warnings.append(msg % a))
    settings = make_settings(tmp_path, ollama_url="http://127.0.0.1:9")  # refused at once (netguard)
    settings.ensure_dirs()
    shutil.copyfile(template_db, settings.db_path)
    app = create_app(settings)
    with running(app) as c:
        wait_until(lambda: keeper_mod.keeper.failures >= 4, what="4 failed attempts")
        o = ollama(c)
        assert o["status"] == "unreachable" and o["loaded"] is False and o["load_error"] == "ollama_down"
        assert o["message_ar"].startswith("تعذر التحميل: ") and "Ollama" in o["message_ar"]
        assert len(warnings) == 1, warnings  # logged once per outage
    assert keeper_mod.keeper.state.running is False


def test_backoff_doubles_from_5_to_60_seconds() -> None:
    assert [keeper_mod.backoff_delay(n) for n in range(1, 8)] == [5, 10, 20, 40, 60, 60, 60]


def test_shutdown_stops_the_keeper_even_during_a_load(
    keep: ModuleType, fake: FakeOllama, ai_app: FastAPI
) -> None:
    fake.loaded = False
    fake.load_delay = 5.0
    with running(ai_app) as c:
        wait_until(lambda: ollama(c)["loading"], what="loading")
        stopping = time.perf_counter()
    assert time.perf_counter() - stopping < 2.5  # cancelled, not waiting for the 5 s load
    assert keeper_mod.keeper.state.running is False and keeper_mod.keeper.state.loading is False
    count = len(fake.loads())
    time.sleep(0.3)
    assert len(fake.loads()) == count


def test_shutdown_completes_when_the_io_layer_swallows_the_cancellation(
    keep: ModuleType,
    fake: FakeOllama,
    ai_app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """On Windows a cancelled socket operation can come back as an I/O error (WinError 995) that httpx maps to
    an HTTP error, i.e. the CancelledError never reaches the keeper's loop. Shutdown must still end it."""

    from app.ai.llm import ModelError

    async def swallowing_load(self: LLM, timeout: float = 0) -> dict[str, Any]:
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            raise ModelError("request_failed", "النموذج غير متاح: تعذر الاتصال بالنموذج") from None
        return {}

    monkeypatch.setattr(LLM, "load", swallowing_load)
    fake.loaded = False
    with running(ai_app) as c:
        wait_until(lambda: ollama(c)["loading"], what="loading")
        task = keeper_mod.keeper._task
        stopping = time.perf_counter()
    assert time.perf_counter() - stopping < 3.0
    assert task is not None and task.done()
    assert keeper_mod.keeper.state.running is False


# --------------------------------------------------------------------------------------------------------
# keep_alive on every llm.py call
# --------------------------------------------------------------------------------------------------------
def test_every_llm_call_carries_keep_alive(fake: FakeOllama) -> None:
    llm = LLM(fake.url, "crm-assistant")
    assert KEEP_ALIVE == "1h" and llm.keep_alive == "1h"
    asyncio.run(llm.json_chat(MESSAGES, SCHEMA))
    assert fake.chats()[-1]["keep_alive"] == "1h"

    async def stream() -> str:
        return "".join([c async for c in llm.stream_chat(MESSAGES)])

    asyncio.run(stream())
    assert fake.chats()[-1]["keep_alive"] == "1h" and fake.chats()[-1]["stream"] is True
    out = asyncio.run(llm.load())
    assert out.get("done_reason") == "load" and public(fake.loads()[-1]) == LOAD_BODY
    assert len(fake.chats()) == 2 and all(r["keep_alive"] == "1h" for r in fake.chats())


def test_job_calls_carry_keep_alive_and_follow_keep_loaded(ai_admin, fake: FakeOllama) -> None:  # noqa: ANN001
    r = ai_admin.post("/api/ai/proofread", json={"text": "شكرا"})
    assert r.status_code == 200, r.text
    assert fake.chats("proofread")[-1]["keep_alive"] == "1h"
    set_ai(ai_admin, keep_loaded=False)
    assert ai_admin.post("/api/ai/proofread", json={"text": "شكرا لكم"}).status_code == 200
    assert "keep_alive" not in fake.chats("proofread")[-1]  # the server default (30m) applies


def test_load_errors_are_explained_in_arabic(fake: FakeOllama) -> None:
    from app.ai.llm import ModelError

    fake.error = "oom"
    with pytest.raises(ModelError) as exc:
        asyncio.run(LLM(fake.url, "crm-assistant").load())
    assert exc.value.reason == "gpu_memory" and "كرت الشاشة" in exc.value.message_ar
    with pytest.raises(ModelError) as exc:
        asyncio.run(LLM("http://127.0.0.1:9", "crm-assistant").load())
    assert exc.value.reason == "ollama_down"


def test_loaded_message_names_the_gpu_share() -> None:
    st = describe_status({"reachable": True, "installed": True, "loaded": True, "gpu_percent": 100.0})
    assert st["status"] == "ok" and st["message_ar"] == "النموذج محمّل على كرت الشاشة (100 %)"
