"""The AI job runner: prompt -> Ollama (JSON schema) -> validation -> ``ai_jobs`` + ``ai_suggestions``.

``run_job(session, kind, inputs, *, actor_user_id)`` returns ``(AiJob, output)``. ``session`` is used for
reading (entities, memory bundle). Writes happen according to ``persist``:

* ``"now"`` (default): a short write transaction of its own, under the process write lock, after the model has
  answered. The caller must NOT hold the write lock (AI routes use a lock-free session for this reason).
* ``"session"``: rows are added to ``session`` and flushed; the caller commits.
* ``"deferred"``: rows are written by a background task once the lock is free; for hooks called from inside
  another package's write transaction (never blocks, never deadlocks).

Validation: the reply must parse as JSON and match ``schemas/<kind>.json``. Array items that break their
schema are dropped when the array keeps its ``minItems`` (Ollama does not enforce ``required`` there);
otherwise one retry with a correction message. Then the job's own checks run (placeholders, citations,
forbidden phrases, lengths, Arabic, unsupported numbers) and may ask for one retry. Flags are kept on the
output and in ``ai_jobs.output_json``.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Literal

from sqlalchemy.orm import Session

from app.ai.bundler import estimate_tokens
from app.ai.jobs.base import (
    Checked,
    JobSpec,
    Prepared,
    SuggestionDraft,
    load_prompt,
    load_schema,
    prompt_version,
)
from app.ai.llm import ModelError, ModelOutputError
from app.ai.runtime import ai_settings, ensure_enabled, get_llm
from app.ai.validation import coerce_to_schema, format_schema, repair, validate_schema
from app.core.errors import AppError
from app.core.ids import new_id
from app.core.time import now_utc, riyadh_today
from app.db.session import SessionLocal, write_lock
from app.models.ai import AiJob, AiSuggestion

log = logging.getLogger("app.ai.jobs")

MAX_ATTEMPTS = 2
WRITE_LOCK_TIMEOUT = 60.0
# The whole request (system rules + memory + job prompt + inputs) stays under this estimate so it fits the
# Modelfile's num_ctx (16384) with room for the answer; num_ctx is never sent, so Ollama would otherwise cut
# the oldest tokens -- the system prompt with the guardrails.
REQUEST_TOKEN_CAP = 12_000
MODEL_NUM_CTX = 16_384
Persist = Literal["now", "session", "deferred"]

_background: set[asyncio.Task[Any]] = set()


@dataclass
class RunResult:
    job: AiJob
    output: dict[str, Any]
    flags: list[str]
    suggestions: list[AiSuggestion] = field(default_factory=list)
    prep: Prepared | None = None


def compose_messages(spec: JobSpec, prep: Prepared) -> list[dict[str, str]]:
    system = load_prompt("_system")
    job_prompt = load_prompt(spec.kind)
    memory = (
        prep.bundle.text if prep.bundle is not None and prep.bundle.text else "(لا توجد ذاكرة لهذه المهمة)"
    )
    return [
        {"role": "system", "content": f"[job:{spec.kind} v{job_prompt.version}]\n{system.text}\n\n{memory}"},
        {
            "role": "user",
            "content": f"{job_prompt.text}\n\n{prep.user_prompt}\n\nReturn only the JSON object.",
        },
    ]


def request_tokens(messages: list[dict[str, str]]) -> int:
    return sum(estimate_tokens(m.get("content") or "") for m in messages)


def fit_request(
    spec: JobSpec, prep: Prepared, cap: int = REQUEST_TOKEN_CAP
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    """Compose the request and, while its estimate exceeds ``cap``, drop the oldest thread line (from the
    bundle and from the THREAD fence of the user prompt). Returns the messages and ``{tokens_est, cap,
    trimmed_messages, over_cap}`` for ``ai_jobs.input_ref_json.request``."""

    messages = compose_messages(spec, prep)
    estimate = request_tokens(messages)
    trimmed = 0
    bundle = prep.bundle
    while estimate > cap and bundle is not None:
        before = bundle.messages_text
        if bundle.drop_oldest_message() is None:
            break
        if before and before in prep.user_prompt:
            prep.user_prompt = prep.user_prompt.replace(before, bundle.messages_text, 1)
        trimmed += 1
        messages = compose_messages(spec, prep)
        estimate = request_tokens(messages)
    if trimmed:
        log.info("ai job %s: %d oldest thread line(s) dropped to fit %d tokens", spec.kind, trimmed, cap)
    if estimate > cap:
        log.warning("ai job %s: request estimated at %d tokens is over the %d cap", spec.kind, estimate, cap)
    info = {"tokens_est": estimate, "cap": cap, "trimmed_messages": trimmed, "over_cap": estimate > cap}
    return messages, info


class _WriteTx:
    """Like ``write_session()`` but with a lock timeout (a mistaken call inside a locked request fails
    instead of hanging)."""

    def __enter__(self) -> Session:
        if not write_lock.acquire(timeout=WRITE_LOCK_TIMEOUT):
            raise AppError("db_busy", "قاعدة البيانات مشغولة، حاول مرة أخرى", 503)
        self.session = SessionLocal()
        return self.session

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        try:
            if exc_type is None:
                self.session.commit()
            else:
                self.session.rollback()
        finally:
            self.session.close()
            write_lock.release()


def _rows(
    job_fields: dict[str, Any], drafts: list[SuggestionDraft], actor: str | None
) -> tuple[AiJob, list[AiSuggestion]]:
    job = AiJob(**job_fields)
    suggestions = [
        AiSuggestion(
            id=new_id(),
            job_id=job.id,
            kind=d.kind,
            conversation_id=d.conversation_id,
            company_id=d.company_id,
            contact_id=d.contact_id,
            payload_json=d.payload,
            decision="pending",
            created_by=actor,
            updated_by=actor,
        )
        for d in drafts
    ]
    return job, suggestions


def _write(
    target: Session,
    job_fields: dict[str, Any],
    drafts: list[SuggestionDraft],
    actor: str | None,
    spec: JobSpec,
    prep: Prepared | None,
    output: dict[str, Any] | None,
) -> tuple[AiJob, list[AiSuggestion]]:
    job, suggestions = _rows(job_fields, drafts, actor)
    target.add(job)
    target.flush()
    if suggestions:
        target.add_all(suggestions)
        target.flush()
    if output is not None and prep is not None:
        spec.on_persist(target, job, output, prep, suggestions)
        target.flush()
    return job, suggestions


async def _persist(
    mode: Persist,
    session: Session,
    job_fields: dict[str, Any],
    drafts: list[SuggestionDraft],
    actor: str | None,
    spec: JobSpec,
    prep: Prepared | None,
    output: dict[str, Any] | None,
) -> tuple[AiJob, list[AiSuggestion]]:
    def write_now() -> tuple[AiJob, list[AiSuggestion]]:
        with _WriteTx() as ws:
            return _write(ws, job_fields, drafts, actor, spec, prep, output)

    if mode == "session":
        return _write(session, job_fields, drafts, actor, spec, prep, output)
    if mode == "now":
        return await asyncio.to_thread(write_now)

    async def later() -> None:
        try:
            await asyncio.to_thread(write_now)
        except Exception:  # noqa: BLE001
            log.exception("deferred write of ai job %s failed", job_fields.get("id"))

    task = asyncio.get_running_loop().create_task(later())
    _background.add(task)
    task.add_done_callback(_background.discard)
    return _rows(job_fields, drafts, actor)


async def drain_background() -> None:
    """Wait for deferred writes (tests and shutdown)."""

    while _background:
        await asyncio.gather(*list(_background), return_exceptions=True)
        await asyncio.sleep(0)  # finished tasks leave the set in a callback: let it run


async def run_job_ex(
    session: Session,
    kind: str,
    inputs: dict[str, Any],
    *,
    actor_user_id: str | None = None,
    persist: Persist = "now",
    suggest: bool = True,
    prepared: Prepared | None = None,
) -> RunResult:
    from app.ai.jobs import get_spec

    spec = get_spec(kind)
    ai = ai_settings(session)
    ensure_enabled(ai)
    prep = prepared or spec.prepare(session, inputs, actor_user_id)
    llm = get_llm(ai)
    schema = load_schema(kind)
    fmt = format_schema(schema)
    temperature = float(ai["temperature_drafts"] if spec.creative else ai["temperature_structured"])
    think = bool(kind == "reply_triage" and ai.get("think_on_triage"))
    base_messages, request = fit_request(spec, prep)
    messages = list(base_messages)
    started_at = now_utc()
    t0 = time.perf_counter()
    tokens_in = tokens_out = 0
    attempts = 0
    invalid: list[str] = []
    warnings: list[str] = []
    checked: Checked | None = None
    job_id = new_id()
    input_ref: dict[str, Any] = {
        "refs": {k: v for k, v in prep.refs.items()},
        "inputs": prep.inputs,
        "bundle": prep.bundle.to_ref() if prep.bundle is not None else None,
        "day": riyadh_today().isoformat(),
        "user_id": actor_user_id,
        "temperature": temperature,
        "think": think,
        "language": prep.language,
        "request": request,
    }

    def fields(status: str, output_json: dict[str, Any] | None, error: str | None) -> dict[str, Any]:
        return {
            "id": job_id,
            "kind": kind,
            "input_ref_json": input_ref,
            "prompt_version": prompt_version(kind),
            "model": llm.model,
            "status": status,
            "latency_ms": int((time.perf_counter() - t0) * 1000),
            "tokens_in": tokens_in or None,
            "tokens_out": tokens_out or None,
            "output_json": output_json,
            "error": error,
            "started_at": started_at,
            "finished_at": now_utc(),
            "created_by": actor_user_id,
            "updated_by": actor_user_id,
        }

    try:
        while True:
            attempts += 1
            can_retry = attempts < MAX_ATTEMPTS
            try:
                res = await llm.json_chat_ex(messages, fmt, think=think, temperature=temperature, retries=1)
            except ModelOutputError as exc:
                invalid += [str(r) for r in (exc.detail or {}).get("raw") or []]
                if can_retry:
                    messages = list(base_messages)
                    continue
                raise
            tokens_in += res.tokens_in
            tokens_out += res.tokens_out
            if attempts == 1 and res.tokens_in:
                # the model's own count of the first request vs. our estimate: a count at num_ctx means
                # Ollama cut the prompt (the estimate is then too optimistic for this text)
                request["prompt_eval_count"] = res.tokens_in
                request["estimate_ratio"] = round(res.tokens_in / max(1, request["tokens_est"]), 3)
                if res.tokens_in >= MODEL_NUM_CTX * 0.98:
                    request["context_overflow"] = True
                    log.warning("ai job %s: prompt_eval_count %d reached num_ctx", kind, res.tokens_in)
            errors, warns = validate_schema(res.data, schema)
            if errors:
                fixed, notes = repair(res.data, schema)
                if notes and not validate_schema(fixed, schema)[0]:
                    res.data = fixed
                    errors, warns = validate_schema(fixed, schema)
                    warns = [*notes, *warns]
            if errors:
                invalid.append(res.raw[:2000])
                if can_retry:
                    messages = [
                        *base_messages,
                        {"role": "assistant", "content": res.raw},
                        {
                            "role": "user",
                            "content": "That JSON does not match the schema: "
                            + "; ".join(errors[:8])
                            + ". Return the corrected JSON object only.",
                        },
                    ]
                    continue
                raise ModelOutputError("أعاد النموذج ردًا لا يطابق المخطط المطلوب", {"errors": errors[:10]})
            warnings = warns
            data = coerce_to_schema(res.data, schema)
            checked = spec.check(session, data, prep, can_retry)
            if checked.retry and can_retry:
                messages = [
                    *base_messages,
                    {"role": "assistant", "content": res.raw},
                    {"role": "user", "content": checked.retry},
                ]
                continue
            break
    except (ModelError, ModelOutputError) as exc:
        error_text = f"{exc.code}: {exc.message_ar}"
        output_json = {"attempts": attempts, "invalid": invalid[-2:], "detail": exc.detail}
        try:
            await _persist(
                persist,
                session,
                fields("failed", output_json, error_text),
                [],
                actor_user_id,
                spec,
                None,
                None,
            )
        except Exception:  # noqa: BLE001 - never hide the model error behind a bookkeeping failure
            log.exception("could not record failed ai job %s", job_id)
        raise

    assert checked is not None
    output = checked.output
    flags = list(checked.flags)
    output_json = {
        "result": output,
        "flags": flags,
        "attempts": attempts,
        "warnings": warnings[:20],
        "invalid": invalid[-2:],
    }
    drafts = spec.suggestions(output, prep) if suggest else []
    job, suggestions = await _persist(
        persist, session, fields("done", output_json, None), drafts, actor_user_id, spec, prep, output
    )
    log.info(
        "ai job %s %s done in %d ms (attempts %d, tokens %s/%s, flags %s)",
        kind,
        job.id,
        job.latency_ms or 0,
        attempts,
        tokens_in,
        tokens_out,
        flags[:5],
    )
    return RunResult(job, output, flags, suggestions, prep)


async def run_job(
    session: Session,
    kind: str,
    inputs: dict[str, Any],
    *,
    actor_user_id: str | None = None,
    persist: Persist = "now",
) -> tuple[AiJob, dict[str, Any]]:
    """Run one AI job; returns the ``ai_jobs`` row and the validated output (see the module docstring)."""

    result = await run_job_ex(session, kind, inputs, actor_user_id=actor_user_id, persist=persist)
    return result.job, result.output


def job_result(job: AiJob) -> dict[str, Any]:
    out = job.output_json or {}
    return out.get("result") if isinstance(out, dict) and isinstance(out.get("result"), dict) else {}


def dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)
