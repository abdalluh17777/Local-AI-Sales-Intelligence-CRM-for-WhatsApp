"""Helpers shared by the AI routers: result envelopes, job statistics and the per-day digest cache."""

from __future__ import annotations

from statistics import median
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai.dto import AiJobDetailOut, AiJobOut, AiResultOut
from app.ai.jobs import RunResult
from app.ai.suggestions import to_out
from app.models.ai import AiJob


def result_out(res: RunResult) -> AiResultOut:
    return AiResultOut(
        job=AiJobOut.model_validate(res.job),
        output=res.output,
        flags=res.flags,
        suggestions=[to_out(s) for s in res.suggestions],
    )


def percentile(values: list[int], pct: float) -> int | None:
    if not values:
        return None
    ordered = sorted(values)
    k = max(0, min(len(ordered) - 1, round(pct / 100 * (len(ordered) - 1))))
    return int(ordered[k])


def latency_stats(session: Session, per_kind: int = 200) -> dict[str, dict[str, Any]]:
    """p50/p95 latency, counts and failures per job kind (over the newest ``per_kind`` jobs of each kind)."""

    stats: dict[str, dict[str, Any]] = {}
    kinds = [k for (k,) in session.execute(select(AiJob.kind).distinct())]
    for kind in kinds:
        rows = session.execute(
            select(AiJob.status, AiJob.latency_ms)
            .where(AiJob.kind == kind)
            .order_by(AiJob.created_at.desc())
            .limit(per_kind)
        ).all()
        done = [int(r.latency_ms) for r in rows if r.status == "done" and r.latency_ms is not None]
        stats[kind] = {
            "count": len(rows),
            "done": len(done),
            "failed": sum(1 for r in rows if r.status == "failed"),
            "p50_ms": int(median(done)) if done else None,
            "p95_ms": percentile(done, 95),
        }
    return stats


def list_jobs(session: Session, kind: str | None, limit: int) -> list[AiJobDetailOut]:
    stmt = select(AiJob)
    if kind:
        stmt = stmt.where(AiJob.kind == kind)
    rows = session.scalars(stmt.order_by(AiJob.created_at.desc()).limit(limit))
    return [AiJobDetailOut.model_validate(r) for r in rows]


def cached_digest(session: Session, user_id: str, day: str) -> AiJob | None:
    return session.scalars(
        select(AiJob)
        .where(
            AiJob.kind == "daily_digest",
            AiJob.status == "done",
            func.json_extract(AiJob.input_ref_json, "$.refs.user_id") == user_id,
            func.json_extract(AiJob.input_ref_json, "$.refs.day") == day,
        )
        .order_by(AiJob.created_at.desc())
        .limit(1)
    ).first()
