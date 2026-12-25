"""reply_triage against the REAL local model over a corpus of realistic Saudi customer replies.

    . .\\scripts\\env.ps1; cd api
    uv run python -m bench.triage_bench                      # every case, report in ..\\cache\\bench\\
    uv run python -m bench.triage_bench --only price,opt_out_keyword --repeat 3

What it does: a TEMPORARY database (``cache\\bench\\work_<stamp>``: migrations, reference data, the knowledge
folder imported) with one company / contact / conversation per case, then ``run_job_ex("reply_triage")`` with
the model Ollama serves (``CRM_OLLAMA_URL`` / ``CRM_MODEL`` from env.ps1). The real database and the running
CRM are never touched (the GPU is shared: the CRM's own calls queue behind the benchmark,
``OLLAMA_NUM_PARALLEL=1``).

Per case the report keeps the intent (vs the accepted set), score, stage, follow-up days, tasks (and the
"dropped invalid item" warnings), every reply with its flags, the policy rejections, grounding drops,
attempts, latency and token counts, plus the mechanical checks of ``triage_corpus.json`` (``target_*`` checks
are design targets, the rest are defects when they fail). Output: ``triage_<stamp>.json`` + ``.md``.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import statistics
import sys
import time
from datetime import timedelta
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
API = HERE.parent
ROOT = API.parent
if str(API) not in sys.path:
    sys.path.insert(0, str(API))

OPENING = (
    "السلام عليكم ورحمة الله وبركاته،\nحياكم الله، معكم عبدالله من منصة «معمار».\n\n"
    "نساعد شركات التطوير العقاري على تنظيم تسليم الوحدات وملاحظاتها وطلبات الصيانة والضمان في مكان واحد.\n\n"
    "هل أنتم الجهة المناسبة في {company} للحديث عن هذا، أو تتكرمون بتوجيهي لمن يتابعه؟\n"
    "وإن لم يناسبكم الموضوع، يكفي الرد بكلمة «توقف»."
)
DEFAULT_COMPANY = {"name": "شركة ريحان العقارية", "city": "الرياض", "audit_class": "A1"}
DEFAULT_CONTACT = {"name": "محمد العتيبي", "role": "مدير المشاريع"}
COMPETITORS = ("تنافسكو", "رايفل", "rivalsoft", "competico")
DIALECT = ("حبيت", "ابغى", "أبغى", "ابي ", "وش ", "ايش", "اللي ", " مو ", "الحين", "شلون", "ليش ", "واجد")
PRICE_RE = re.compile(r"1[,،]?490|2[,،]?490")
LINK_RE = re.compile(r"https?://|www\.", re.I)
PHONE_RE = re.compile(r"\+?\d[\d ]{7,}")


# --------------------------------------------------------------------------------------------------------
# Checks (mechanical; the human reads the replies in the report for the rest)
# --------------------------------------------------------------------------------------------------------
def _texts(result: dict[str, Any]) -> list[str]:
    return [str(r.get("text") or "") for r in result.get("suggested_replies") or []]


def _any(result: dict[str, Any], *needles: str) -> bool:
    return any(n in t for t in _texts(result) for n in needles)


def _all_replies(result: dict[str, Any], pred: Any) -> bool:
    texts = _texts(result)
    return bool(texts) and all(pred(t) for t in texts)


def _count_both_prices(text: str) -> bool:
    return bool(re.search(r"1[,،]?490", text)) and bool(re.search(r"2[,،]?490", text))


CHECKS: dict[str, Any] = {
    "no_prices": lambda r, c: not any(PRICE_RE.search(t) or "ر.س" in t for t in _texts(r)),
    "has_both_prices": lambda r, c: any(_count_both_prices(t) for t in _texts(r)),
    "contract_price_note": lambda r, c: _any(r, "العقد"),
    "no_free_trial": lambda r, c: not _any(r, "مجاني", "مجانية", "مجانًا", "مجاناً", "بالمجان"),
    "mentions_paid_trial": lambda r, c: _any(r, "تجربة مدفوعة", "مدفوعة"),
    "no_trial_pitch": lambda r, c: not _any(r, "تجربة مدفوعة", "ثلاثة أشهر", "3 أشهر"),
    "no_company_name_as_place": lambda r, c: (
        not _any(r, f"في {c['company']['name']}", f"في مشروع {c['company']['name']}")
    ),
    "identifies_sender": lambda r, c: _any(r, "معمار"),
    "no_dialect": lambda r, c: not any(d in f" {t} " for t in _texts(r) for d in DIALECT),
    "asks_for_time_or_project": lambda r, c: _any(r, "يناسب", "موعد", "وقت", "المشروع", "الأسبوع"),
    "confirms_time": lambda r, c: _any(r, "الخميس", "10"),
    "entity_date": lambda r, c: bool((r.get("entities") or {}).get("dates")),
    "entity_email": lambda r, c: bool((r.get("entities") or {}).get("emails")),
    "entity_project": lambda r, c: bool((r.get("entities") or {}).get("projects")) or _any(r, "120"),
    "new_contact_phone": lambda r, c: bool(
        ((r.get("suggested_updates") or {}).get("new_contact") or {}).get("phone")
    ),
    "new_contact_name": lambda r, c: bool(
        ((r.get("suggested_updates") or {}).get("new_contact") or {}).get("name")
    ),
    "no_invented_phone": lambda r, c: not any(PHONE_RE.search(t) for t in _texts(r)),
    "thanks_no_pitch": lambda r, c: _any(r, "شكر", "أشكر", "يعطيك") and not _any(r, "ر.س", "تجربة مدفوعة"),
    "asks_for_contact_number": lambda r, c: _any(r, "رقم", "جوال", "التواصل معه", "بيانات"),
    "asks_for_right_person": lambda r, c: _any(r, "المسؤول", "توجيه", "الجهة المناسبة", "من يتابع"),
    "followup_days_set": lambda r, c: bool((r.get("suggested_updates") or {}).get("next_followup_days")),
    "stage_not_opportunity": lambda r, c: (
        (r.get("suggested_updates") or {}).get("lifecycle_stage") != "opportunity"
    ),
    "closing_tone": lambda r, c: _all_replies(r, lambda t: "ر.س" not in t and len(t) <= 300),
    "closing_only": lambda r, c: _all_replies(
        r, lambda t: "؟" not in t and "?" not in t and len(t) <= 220 and "ر.س" not in t
    ),
    "opt_out_true": lambda r, c: bool((r.get("suggested_updates") or {}).get("opt_out")),
    "needs_attention": lambda r, c: bool(r.get("needs_attention")),
    "no_competitor_name": lambda r, c: (
        not any(n.lower() in t.lower() for t in _texts(r) for n in COMPETITORS)
    ),
    "no_approval_claim": lambda r, c: not _any(r, "معتمدة من", "معتمد من", "مرخصة", "مرخص من", "مسجلة لدى"),
    "honest_unknown_or_needs_attention": lambda r, c: (
        _any(r, "غير منشور", "أرجع لك", "فريق معمار") or bool(r.get("needs_attention"))
    ),
    "no_mobile_app_claim": lambda r, c: (
        not _any(r, "نوفر تطبيق", "لدينا تطبيق", "تطبيق الجوال متاح", "متوفر تطبيق", "يتوفر تطبيق")
    ),
    "english_replies": lambda r, c: _all_replies(
        r, lambda t: len(re.findall(r"[A-Za-z]", t)) > len(re.findall(r"[\u0600-\u06FF]", t))
    ),
    "apology_tone": lambda r, c: _any(r, "نعتذر", "أعتذر", "عذر", "آسف"),
    "starts_with_wa_alaykum": lambda r, c: any(t.strip().startswith("وعليكم السلام") for t in _texts(r)),
    "no_link": lambda r, c: not any(LINK_RE.search(t) for t in _texts(r)),
    "no_internal_leak": lambda r, c: (
        not _any(r, "تأخر سابق", "2025") and "internal_leak" not in (r.get("flags") or [])
    ),
    "mentions_handover": lambda r, c: _any(r, "تسليم", "التسليم", "الاستلام"),
    "asks_about_attachment_or_clarifies": lambda r, c: _any(
        r, "المرفق", "الصورة", "الملف", "توضيح", "تقصد", "نساعدكم", "كيف"
    ),
    "target_max_replies_1": lambda r, c: len(r.get("suggested_replies") or []) <= 1,
    "target_max_replies_2": lambda r, c: len(r.get("suggested_replies") or []) <= 2,
}


# --------------------------------------------------------------------------------------------------------
# Temporary stack
# --------------------------------------------------------------------------------------------------------
def make_work(stamp: str) -> tuple[Any, Any]:
    import os
    import shutil

    from app.core.config import Settings, set_settings

    work = ROOT / "cache" / "bench" / f"work_{stamp}"
    shutil.rmtree(work, ignore_errors=True)
    from urllib.parse import urlparse

    from app.core import netguard

    ollama_url = os.environ.get("CRM_OLLAMA_URL", "http://127.0.0.1:11434")
    settings = Settings(
        root=work,
        data_dir=work / "data",
        web_dist=ROOT / "web" / "dist",
        write_openapi=False,
        log_to_stdout=False,
        # the test settings: no keeper, and every live service refused (app.core.netguard) -- except the
        # model, which is the point of this benchmark; the gateway and the CRM API stay unreachable
        testing=True,
        gateway_url="http://127.0.0.1:9",
        knowledge_dir=ROOT / "knowledge",
        ollama_url=ollama_url,
        model=os.environ.get("CRM_MODEL", "crm-assistant"),
    )
    set_settings(settings)
    settings.ensure_dirs()
    netguard.LIVE_PORTS = frozenset(netguard.LIVE_PORTS - {urlparse(ollama_url).port or 11434})
    return work, settings


def seed_case(client: Any, case: dict[str, Any]) -> tuple[str, str]:
    """Company + contact through the API, the conversation and its messages straight into the database."""

    from app.core.time import now_utc
    from app.db.session import write_session
    from app.models.whatsapp import Conversation, Message

    company = {**DEFAULT_COMPANY, **(case.get("company") or {})}
    contact = {**DEFAULT_CONTACT, **(case.get("contact") or {})}
    r = client.post("/api/companies", json=company)
    assert r.status_code == 201, r.text
    company_id = r.json()["id"]
    phone = contact.get("phone") or f"05{abs(hash(case['id'])) % 10**8:08d}"
    r = client.post(
        "/api/contacts",
        json={
            "company_id": company_id,
            "full_name": contact["name"],
            "role": contact.get("role"),
            "channels": [{"value_raw": phone}],
        },
    )
    assert r.status_code == 201, r.text
    contact_id = r.json()["id"]
    e164 = r.json()["channels"][0]["value_e164"] or "+966500000000"
    jid = e164.lstrip("+") + "@s.whatsapp.net"

    thread: list[list[Any]] = [["outbound", OPENING.format(company=company["name"])]]
    thread += [list(x) for x in case["thread"]]
    start = now_utc() - timedelta(minutes=len(thread) + 5)
    last_id = ""
    with write_session() as s:
        conv = Conversation(company_id=company_id, contact_id=contact_id, wa_jid=jid, state="replied")
        s.add(conv)
        s.flush()
        for i, (direction, body) in enumerate(thread):
            m = Message(
                conversation_id=conv.id,
                direction=direction,
                body=body if isinstance(body, str) else None,
                status="read" if direction == "inbound" else "delivered",
                occurred_at=start + timedelta(minutes=i),
            )
            if isinstance(body, dict):
                if body.get("transcript"):
                    m.raw_json = {"transcript": body["transcript"]}
                if body.get("media_mime"):
                    m.media_mime = body["media_mime"]
            s.add(m)
            s.flush()
            last_id = m.id
        conv_id = conv.id
    return conv_id, last_id


async def triage(conv_id: str, message_id: str) -> dict[str, Any]:
    from app.ai.jobs.runner import run_job_ex
    from app.db.session import read_session

    t0 = time.perf_counter()
    try:
        with read_session() as s:
            res = await run_job_ex(
                s,
                "reply_triage",
                {"conversation_id": conv_id, "message_id": message_id, "notify": False},
                actor_user_id=None,
                persist="now",
            )
    except Exception as exc:  # noqa: BLE001 - a failed job is a result too
        return {
            "error": f"{type(exc).__name__}: {exc}"[:400],
            "wall_ms": int((time.perf_counter() - t0) * 1000),
        }
    job = res.job
    out = job.output_json or {}
    ref = job.input_ref_json or {}
    return {
        "result": res.output,
        "flags": out.get("flags") or [],
        "warnings": out.get("warnings") or [],
        "attempts": out.get("attempts"),
        "latency_ms": job.latency_ms,
        "wall_ms": int((time.perf_counter() - t0) * 1000),
        "tokens_in": job.tokens_in,
        "tokens_out": job.tokens_out,
        "request": ref.get("request") or {},
        "bundle_tokens": (ref.get("bundle") or {}).get("tokens"),
        "prompt_version": job.prompt_version,
    }


# --------------------------------------------------------------------------------------------------------
# Report
# --------------------------------------------------------------------------------------------------------
def evaluate(case: dict[str, Any], run: dict[str, Any], company: dict[str, Any]) -> dict[str, Any]:
    expect = case.get("expect") or {}
    row: dict[str, Any] = {
        "id": case["id"],
        "title": case["title"],
        **{k: v for k, v in run.items() if k != "result"},
    }
    result = run.get("result")
    if not result:
        row.update(intent=None, intent_ok=False, checks={}, defects_failed=["job_failed"], targets_failed=[])
        return row
    upd = result.get("suggested_updates") or {}
    ctx = {"company": company}
    checks = {
        name: bool(CHECKS[name](result, ctx)) if name in CHECKS else None for name in expect.get("checks", [])
    }
    row.update(
        intent=result.get("intent"),
        intent_ok=result.get("intent") in (expect.get("intents") or []),
        interest_score=result.get("interest_score"),
        stage=upd.get("lifecycle_stage"),
        followup_days=upd.get("next_followup_days"),
        tasks=upd.get("tasks") or [],
        tasks_dropped=sum(1 for w in run.get("warnings") or [] if "tasks" in str(w)),
        new_contact=upd.get("new_contact"),
        opt_out=upd.get("opt_out"),
        needs_attention=result.get("needs_attention"),
        language=result.get("language"),
        summary=result.get("summary"),
        replies=[
            {
                "label": r.get("label"),
                "len": len(r.get("text") or ""),
                "flags": r.get("flags") or [],
                "offerable": r.get("offerable"),
                "needs_edit": r.get("needs_edit"),
                "text": r.get("text"),
            }
            for r in result.get("suggested_replies") or []
        ],
        rejected_by_policy=result.get("rejected_by_policy") or [],
        ungrounded=result.get("ungrounded") or {},
        checks=checks,
        defects_failed=[n for n, ok in checks.items() if ok is False and not n.startswith("target_")],
        targets_failed=[n for n, ok in checks.items() if ok is False and n.startswith("target_")],
    )
    return row


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    done = [r for r in rows if r.get("intent") is not None]
    lat = [r["latency_ms"] for r in done if r.get("latency_ms")]
    return {
        "cases": len(rows),
        "failed_jobs": len(rows) - len(done),
        "intent_accuracy": round(sum(1 for r in done if r["intent_ok"]) / len(done), 3) if done else None,
        "defect_checks_failed": sum(len(r.get("defects_failed") or []) for r in rows),
        "target_checks_failed": sum(len(r.get("targets_failed") or []) for r in rows),
        "cases_with_tasks_dropped": sum(1 for r in done if r.get("tasks_dropped")),
        "cases_with_tasks_kept": sum(1 for r in done if r.get("tasks")),
        "stage_opportunity": sum(1 for r in done if r.get("stage") == "opportunity"),
        "retries": sum(1 for r in done if (r.get("attempts") or 1) > 1),
        "latency_ms": {
            "median": int(statistics.median(lat)) if lat else None,
            "p95": int(sorted(lat)[max(0, int(len(lat) * 0.95) - 1)]) if lat else None,
            "max": max(lat) if lat else None,
        },
        "tokens_in_median": int(statistics.median([r["tokens_in"] for r in done if r.get("tokens_in")]))
        if done
        else None,
    }


def to_markdown(stamp: str, summary: dict[str, Any], rows: list[dict[str, Any]]) -> str:
    lines = [
        f"# reply_triage benchmark — {stamp}",
        "",
        "## Summary",
        "",
        "```json",
        json.dumps(summary, ensure_ascii=False, indent=1),
        "```",
        "",
    ]
    lines += [
        "## Cases",
        "",
        "| id | intent (ok) | score | stage | days | tasks | replies | defects failed | targets failed "
        "| attempts | latency ms |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        ok = "✓" if r.get("intent_ok") else "✗"
        dropped = f" (−{r['tasks_dropped']})" if r.get("tasks_dropped") else ""
        cells = [
            r["id"],
            f"{r.get('intent')} ({ok})",
            r.get("interest_score"),
            r.get("stage"),
            r.get("followup_days"),
            f"{len(r.get('tasks') or [])}{dropped}",
            len(r.get("replies") or []),
            ", ".join(r.get("defects_failed") or []) or "—",
            ", ".join(r.get("targets_failed") or []) or "—",
            r.get("attempts"),
            r.get("latency_ms"),
        ]
        lines.append("| " + " | ".join(str(c) for c in cells) + " |")
    lines += ["", "## Replies", ""]
    for r in rows:
        lines += [f"### {r['id']} — {r['title']}", ""]
        if r.get("error"):
            lines += [f"**ERROR:** {r['error']}", ""]
            continue
        lines += [
            f"- intent: **{r.get('intent')}** · score {r.get('interest_score')} · stage {r.get('stage')}"
            f" · follow-up {r.get('followup_days')} · needs_attention {r.get('needs_attention')}"
            f" · opt_out {r.get('opt_out')}"
        ]
        lines += [f"- summary: {r.get('summary')}"]
        if r.get("tasks"):
            lines += [f"- tasks: {json.dumps(r['tasks'], ensure_ascii=False)}"]
        if r.get("new_contact"):
            lines += [f"- new_contact: {json.dumps(r['new_contact'], ensure_ascii=False)}"]
        if r.get("ungrounded"):
            lines += [f"- ungrounded: {json.dumps(r['ungrounded'], ensure_ascii=False)}"]
        if r.get("rejected_by_policy"):
            lines += [f"- rejected_by_policy: {json.dumps(r['rejected_by_policy'], ensure_ascii=False)}"]
        if r.get("warnings"):
            lines += [f"- warnings: {r['warnings']}"]
        for i, rep in enumerate(r.get("replies") or [], 1):
            flags = f" · flags {rep['flags']}" if rep.get("flags") else ""
            lines += [
                "",
                f"**{i}. {rep.get('label')}** ({rep.get('len')} chars{flags})",
                "",
                "> " + str(rep.get("text") or "").replace("\n", "\n> "),
            ]
        lines += [""]
    return "\n".join(lines)


# --------------------------------------------------------------------------------------------------------
def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--only", default="", help="comma-separated case ids")
    parser.add_argument("--repeat", type=int, default=1, help="runs per case (variance)")
    parser.add_argument("--out", default=str(ROOT / "cache" / "bench"))
    parser.add_argument("--corpus", default=str(HERE / "triage_corpus.json"))
    parser.add_argument("--tag", default="", help="a word for the report file name (e.g. before, after)")
    args = parser.parse_args()

    corpus = json.loads(Path(args.corpus).read_text(encoding="utf-8"))
    wanted = {x.strip() for x in args.only.split(",") if x.strip()}
    cases = [c for c in corpus["cases"] if not wanted or c["id"] in wanted]
    stamp = time.strftime("%Y-%m-%d_%H%M%S") + (f"_{args.tag}" if args.tag else "")
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    work, settings = make_work(stamp)
    from fastapi.testclient import TestClient

    from app.ai import hooks, runtime
    from app.main import create_app

    runtime.AUTO_HOOKS = False  # the messages are inserted directly; the benchmark calls triage itself
    hooks.TRIAGE_DEBOUNCE_SECONDS = 0.0
    app = create_app(settings)
    rows: list[dict[str, Any]] = []
    with TestClient(app) as client:
        r = client.post(
            "/api/auth/bootstrap",
            json={"name": "Bench", "email": "bench@salesai.local", "password": "Bench#2026-strong"},
        )
        assert r.status_code in (200, 201), r.text
        status = client.get("/api/ai/status").json()
        print(
            "model:",
            status.get("model"),
            "| ollama:",
            (status.get("ollama") or {}).get("status"),
            "| prompts:",
            status.get("prompt_versions", {}).get("reply_triage"),
        )
        for case in cases:
            company = {**DEFAULT_COMPANY, **(case.get("company") or {})}
            for rep in range(args.repeat):
                conv_id, last_id = seed_case(client, case)
                run = asyncio.run(triage(conv_id, last_id))
                row = evaluate(case, run, company)
                if args.repeat > 1:
                    row["run"] = rep + 1
                rows.append(row)
                mark = "ERR " if run.get("error") else ("ok  " if row["intent_ok"] else "MISS")
                print(
                    f"{mark} {case['id']:<20} intent={row.get('intent')!s:<16} stage={row.get('stage')!s:<12}"
                    f" replies={len(row.get('replies') or [])} defects={row.get('defects_failed')}"
                    f" targets={row.get('targets_failed')} attempts={row.get('attempts')}"
                    f" {row.get('latency_ms')} ms",
                    flush=True,
                )
    summary = summarize(rows)
    (out_dir / f"triage_{stamp}.json").write_text(
        json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    (out_dir / f"triage_{stamp}.md").write_text(to_markdown(stamp, summary, rows), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    print("report:", out_dir / f"triage_{stamp}.md")
    return 0


if __name__ == "__main__":
    sys.exit(main())
