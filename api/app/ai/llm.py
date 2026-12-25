"""Ollama client.

Every request goes to one model name (``crm-assistant`` by default) that is pinned fully on the GPU.
Runner options never change between requests, so the model is never reloaded: ``num_ctx`` is never sent (the
Modelfile default applies); only ``temperature`` is passed. ``think`` is off unless the caller asks for it.

Residency: every request carries ``keep_alive`` (``KEEP_ALIVE`` = "1h" unless the ``ai.keep_loaded`` setting
is off), which wins over the shared server's ``OLLAMA_KEEP_ALIVE`` for this model without changing the
server's settings; :meth:`LLM.load` is Ollama's documented load call (``/api/generate`` with an empty
prompt) used by :mod:`app.ai.keeper` to load the model at startup and keep it loaded.

Errors are raised as :class:`ModelError` (an ``AppError`` with an Arabic, user-safe message), so a router can
let them propagate and the client receives ``{"error": {"code": "model_unavailable", ...}}`` with status 503.
"""

from __future__ import annotations

import json
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.core import netguard
from app.core.errors import AppError

UNAVAILABLE_PREFIX = "النموذج غير متاح"
# Per-request residency (Ollama ``keep_alive``): the model stays loaded this long after the last request or
# keep-alive ping, so the GPU is free again within an hour after the CRM stops.
KEEP_ALIVE = "1h"
LOAD_TIMEOUT_SECONDS = 300.0  # a cold load reads ~7 GB from disk into VRAM
GPU_WARNING_AR = (
    "النموذج يعمل جزئيًا على المعالج ({pct}% فقط على كرت الشاشة). سياسة النظام: كرت الشاشة فقط؛ "
    "أغلق البرامج التي تستخدم كرت الشاشة ثم أعد تشغيل Ollama."
)


class ModelError(AppError):
    """The model could not answer (Ollama down, model missing, out of GPU memory, timeout...)."""

    def __init__(self, reason: str, message_ar: str, status: int = 503, detail: Any = None) -> None:
        super().__init__("model_unavailable", message_ar, status, {"reason": reason, **(detail or {})})
        self.reason = reason


class ModelOutputError(AppError):
    """The model answered, but not with valid JSON for the requested schema."""

    def __init__(self, message_ar: str = "أعاد النموذج ردًا غير صالح", detail: Any = None) -> None:
        super().__init__("model_invalid_output", message_ar, 502, detail)


def explain(detail: str, model: str) -> tuple[str, str]:
    """Map an Ollama error text to ``(reason, Arabic message)``."""

    text = (detail or "").lower()
    if "not found" in text and ("model" in text or model.lower() in text):
        return "model_missing", (
            f"{UNAVAILABLE_PREFIX}: النموذج «{model}» غير مثبت. شغّل scripts\\start.ps1 مرة واحدة لإنشائه."
        )
    if any(
        k in text
        for k in ("out of memory", "cudamalloc", "insufficient", "requires more", "unable to allocate")
    ):
        return "gpu_memory", (
            f"{UNAVAILABLE_PREFIX}: لا تتسع ذاكرة كرت الشاشة للنموذج، ولا يُحمَّل على المعالج أبدًا. "
            "أغلق البرامج التي تستخدم كرت الشاشة (الألعاب أو المتصفحات بتسريع الرسوميات) ثم أعد المحاولة."
        )
    snippet = (detail or "").strip()[:300]
    return "model_error", f"{UNAVAILABLE_PREFIX}: خطأ من خادم النموذج ({snippet})"


def _down() -> ModelError:
    return ModelError(
        "ollama_down",
        f"{UNAVAILABLE_PREFIX}: خادم Ollama لا يعمل. شغّل النظام من START_CRM.bat ثم أعد المحاولة.",
    )


def _http_failure(exc: httpx.HTTPError) -> ModelError:
    if isinstance(exc, httpx.TimeoutException):
        return ModelError("timeout", f"{UNAVAILABLE_PREFIX}: انتهت مهلة انتظار رد النموذج. أعد المحاولة.")
    return ModelError(
        "request_failed", f"{UNAVAILABLE_PREFIX}: تعذر الاتصال بالنموذج ({str(exc) or type(exc).__name__})"
    )


@dataclass
class ChatResult:
    """One structured answer plus the bookkeeping stored in ``ai_jobs``."""

    data: dict[str, Any]
    raw: str
    tokens_in: int = 0
    tokens_out: int = 0
    latency_ms: int = 0
    attempts: int = 1
    invalid_raw: list[str] = field(default_factory=list)


def _as_messages(messages_or_prompt: list[dict[str, Any]] | str) -> list[dict[str, Any]]:
    if isinstance(messages_or_prompt, str):
        return [{"role": "user", "content": messages_or_prompt}]
    return list(messages_or_prompt)


class LLM:
    """Thin async client for one Ollama server and one model name.

    A short-lived ``httpx.AsyncClient`` is opened per call: requests are seconds long, and this
    keeps the client
    usable from any event loop (the API loop, background tasks, tests).
    """

    def __init__(
        self, base_url: str, model: str, *, timeout: float = 240.0, keep_alive: str | None = KEEP_ALIVE
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout = httpx.Timeout(timeout, connect=3.0)
        # None = omit the field: the server default (OLLAMA_KEEP_ALIVE) applies
        self.keep_alive = keep_alive

    def _client(self, timeout: httpx.Timeout | None = None) -> httpx.AsyncClient:
        # tests never reach the live Ollama (app.core.netguard, )
        transport = netguard.transport_for(self.base_url)
        return httpx.AsyncClient(base_url=self.base_url, timeout=timeout or self.timeout, transport=transport)

    @staticmethod
    def _options(temperature: float | None) -> dict[str, Any]:
        # Only the temperature: any other runner option (num_ctx above all) would reload the shared model.
        return {} if temperature is None else {"temperature": float(temperature)}

    def _residency(self, body: dict[str, Any]) -> dict[str, Any]:
        if self.keep_alive is not None:
            body["keep_alive"] = self.keep_alive
        return body

    # -- load / keep-alive -------------------------------------------------------------------------------
    async def load(self, timeout: float = LOAD_TIMEOUT_SECONDS) -> dict[str, Any]:
        """Load the model into VRAM without generating (Ollama: ``/api/generate`` with an empty prompt).

        On a loaded model it only renews ``keep_alive``. With ``num_gpu 999`` (Modelfile) a GPU without
        room for the whole model makes Ollama refuse (``gpu_memory``) instead of running on the CPU.
        """

        body = self._residency({"model": self.model, "prompt": "", "stream": False})
        try:
            async with self._client(httpx.Timeout(timeout, connect=3.0)) as client:
                r = await client.post("/api/generate", json=body)
        except httpx.ConnectError:
            raise _down() from None
        except httpx.HTTPError as exc:
            raise _http_failure(exc) from None
        try:
            payload = r.json()
        except ValueError:
            payload = None
        if not isinstance(payload, dict):
            payload = {}
        if r.status_code != 200 or payload.get("error"):
            reason, message = explain(str(payload.get("error") or r.text), self.model)
            raise ModelError(reason, message)
        return payload

    # -- streaming ---------------------------------------------------------------------------------------
    async def stream_chat(
        self, messages: list[dict[str, Any]], think: bool = False, temperature: float = 0.7
    ) -> AsyncIterator[str]:
        """Stream reply text (thinking, when enabled, is not returned)."""

        body = self._residency(
            {
                "model": self.model,
                "messages": messages,
                "stream": True,
                "think": think,
                "options": self._options(temperature),
            }
        )
        try:
            async with self._client() as client, client.stream("POST", "/api/chat", json=body) as r:
                if r.status_code != 200:
                    reason, message = explain((await r.aread()).decode(errors="replace"), self.model)
                    raise ModelError(reason, message)
                async for line in r.aiter_lines():
                    if not line:
                        continue
                    chunk = json.loads(line)
                    if "error" in chunk:
                        reason, message = explain(str(chunk["error"]), self.model)
                        raise ModelError(reason, message)
                    text = chunk.get("message", {}).get("content")
                    if text:
                        yield text
                    if chunk.get("done"):
                        return
        except httpx.ConnectError:
            raise _down() from None
        except httpx.HTTPError as exc:
            raise _http_failure(exc) from None

    # -- structured --------------------------------------------------------------------------------------
    async def json_chat_ex(
        self,
        messages_or_prompt: list[dict[str, Any]] | str,
        schema: dict[str, Any],
        *,
        think: bool = False,
        temperature: float = 0.2,
        retries: int = 2,
    ) -> ChatResult:
        """Structured call: Ollama constrains decoding to ``schema`` (``format``).

        ``retries`` is the total number of attempts when the reply is not valid JSON (2 = one retry).
        """

        body = self._residency(
            {
                "model": self.model,
                "messages": _as_messages(messages_or_prompt),
                "stream": False,
                "think": think,
                "format": schema,
                "options": self._options(temperature),
            }
        )
        started = time.perf_counter()
        result = ChatResult(data={}, raw="")
        attempts = max(1, int(retries))
        async with self._client() as client:
            for attempt in range(1, attempts + 1):
                try:
                    r = await client.post("/api/chat", json=body)
                except httpx.ConnectError:
                    raise _down() from None
                except httpx.HTTPError as exc:
                    raise _http_failure(exc) from None
                if r.status_code != 200:
                    try:
                        detail = str(r.json().get("error") or r.text)
                    except ValueError:
                        detail = r.text
                    reason, message = explain(detail, self.model)
                    raise ModelError(reason, message)
                try:
                    payload = r.json()
                except ValueError:
                    payload = {}
                result.tokens_in += int(payload.get("prompt_eval_count") or 0)
                result.tokens_out += int(payload.get("eval_count") or 0)
                raw = str((payload.get("message") or {}).get("content") or "")
                result.attempts = attempt
                try:
                    data = json.loads(raw)
                except (json.JSONDecodeError, TypeError):
                    result.invalid_raw.append(raw[:2000])
                    continue
                if not isinstance(data, dict):
                    result.invalid_raw.append(raw[:2000])
                    continue
                result.data, result.raw = data, raw
                result.latency_ms = int((time.perf_counter() - started) * 1000)
                return result
        result.latency_ms = int((time.perf_counter() - started) * 1000)
        raise ModelOutputError(
            "أعاد النموذج ردًا غير صالح (ليس JSON) بعد إعادة المحاولة",
            {"attempts": result.attempts, "raw": result.invalid_raw[-1:] or None},
        )

    async def json_chat(
        self,
        messages_or_prompt: list[dict[str, Any]] | str,
        schema: dict[str, Any],
        think: bool = False,
        temperature: float = 0.2,
        retries: int = 2,
    ) -> dict[str, Any]:
        """Returns the parsed JSON object only."""

        result = await self.json_chat_ex(
            messages_or_prompt, schema, think=think, temperature=temperature, retries=retries
        )
        return result.data

    # -- status ------------------------------------------------------------------------------------------
    async def status(self, timeout: float = 2.0) -> dict[str, Any]:
        """Is Ollama up, is the model installed, and where is it loaded (GPU share)?"""

        result: dict[str, Any] = {
            "ollama": None,
            "reachable": False,
            "model": self.model,
            "installed": False,
            "loaded": False,
            "gpu_percent": None,
            "vram_gb": None,
            "size_gb": None,
            "context_length": None,
        }
        try:
            async with self._client(httpx.Timeout(timeout, connect=1.0)) as client:
                result["ollama"] = (await client.get("/api/version")).json().get("version")
                result["reachable"] = True
                tags = (await client.get("/api/tags")).json().get("models") or []
                result["installed"] = any(_same_model(m.get("name", ""), self.model) for m in tags)
                for m in (await client.get("/api/ps")).json().get("models") or []:
                    if _same_model(m.get("name", ""), self.model):
                        size = float(m.get("size") or 0)
                        vram = float(m.get("size_vram") or 0)
                        result["loaded"] = True
                        result["gpu_percent"] = round(100 * vram / size, 1) if size else None
                        result["vram_gb"] = round(vram / 1e9, 2)
                        result["size_gb"] = round(size / 1e9, 2)
                        result["context_length"] = m.get("context_length")
                        result["expires_at"] = m.get("expires_at")
        except (httpx.HTTPError, ValueError):
            pass
        return describe_status(result)


def _same_model(name: str, model: str) -> bool:
    name, model = name.strip().lower(), model.strip().lower()
    if ":" not in model:
        return name.split(":")[0] == model
    return name == model


def describe_status(status: dict[str, Any]) -> dict[str, Any]:
    """Add ``status`` (health vocabulary) and an Arabic ``message_ar``/``warning_ar`` to a raw status."""

    out = dict(status)
    if not out.get("reachable"):
        out["status"] = "unreachable"
        out["message_ar"] = f"{UNAVAILABLE_PREFIX}: خادم Ollama لا يعمل."
    elif not out.get("installed"):
        out["status"] = "error"
        out["message_ar"] = f"{UNAVAILABLE_PREFIX}: النموذج «{out.get('model')}» غير مثبت."
    elif not out.get("loaded"):
        out["status"] = "ok"
        out["message_ar"] = "النموذج جاهز وغير محمّل الآن؛ يُحمَّل على كرت الشاشة عند أول طلب (ثوانٍ)."
    else:
        pct = out.get("gpu_percent")
        if pct is not None and pct < 100:
            out["status"] = "degraded"
            out["warning_ar"] = GPU_WARNING_AR.format(pct=pct)
            out["message_ar"] = out["warning_ar"]
        else:
            out["status"] = "ok"
            share = f" ({pct:g} %)" if pct is not None else ""
            out["message_ar"] = f"النموذج محمّل على كرت الشاشة{share}"
    return out
