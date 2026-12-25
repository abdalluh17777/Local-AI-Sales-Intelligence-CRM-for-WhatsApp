"""Quality-check and create the first-message templates from docs/templates/opening_templates_v1.json.

    . .\\scripts\\env.ps1; cd api
    uv run python ..\\scripts\\seed_opening_templates.py --check            # no database writes
    uv run python ..\\scripts\\seed_opening_templates.py --create           # check, then create or update

The check renders every variant for every company in the CRM (with and without a sender name, and for the
templates that use {{ ai_hook }} with a 180-character hook, the hook writer's maximum), and fails when a
variant is invalid, renders with missing variables, exceeds 450 characters (the first-message limit in
knowledge/style/tone-and-register.md), contains a link, a dialect word the proofreader rejects, or a phrase
from knowledge/style/forbidden.md. Writes go through the CRM's own template service (audited, actor = the
first active admin, like the import CLI): a missing template is created; for one that exists (same name) the
base body and each variant (same label) whose text differs from this file are updated, a variant missing from
the database is added, and variants the operator added in the app are left alone.
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from pathlib import Path

from sqlalchemy import select

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "docs" / "templates" / "opening_templates_v1.json"
FORBIDDEN_DOC = ROOT / "knowledge" / "style" / "forbidden.md"
MAX_CHARS = 450
HOOK_SAMPLE = (
    "لاحظت أن مشروعكم السكني في شمال الرياض في مرحلة التشطيبات النهائية، "
    "وأن التسليم للملاك يقترب خلال الأشهر المقبلة بإذن الله تعالى."
)


def _hook(n: int = 180) -> str:
    text = HOOK_SAMPLE
    while len(text) < n:
        text += " " + HOOK_SAMPLE
    return text[:n].rstrip()


def check(session) -> tuple[bool, list[dict]]:
    from app.ai import validation
    from app.campaigns import render
    from app.models import Company

    spec = json.loads(SOURCE.read_text(encoding="utf-8"))
    phrases = validation.parse_forbidden([FORBIDDEN_DOC.read_text(encoding="utf-8")])
    companies = list(session.scalars(select(Company).where(Company.is_archived.is_(False))))
    ok = True
    report = []
    for t in spec["templates"]:
        for v in t["variants"]:
            errors = render.validate_template(v["body"])
            uses_hook = "ai_hook" in v["body"]
            lengths, problems, samples = [], set(), []
            for sender in ("عبدالله", ""):
                for hook in [_hook(180), ""] if uses_hook else [""]:
                    for i, c in enumerate(companies):
                        brand = {"company": "معمار", "sender_name": sender}
                        ctx = render.build_context(c, None, brand, hook)
                        res = render.render_text(v["body"], ctx, seed=f"qa:{c.id}")
                        if not res.ok:
                            problems.add(f"render:{res.missing_variables or res.errors}")
                            continue
                        text = res.text
                        lengths.append(len(text))
                        if len(text) > MAX_CHARS:
                            problems.add(f"too_long>{MAX_CHARS}")
                        if validation.has_link(text):
                            problems.add("link")
                        for w in validation.dialect_hits(text):
                            problems.add(f"dialect:{w}")
                        for p in validation.forbidden_hits(text, phrases):
                            problems.add(f"forbidden:{p}")
                        if sender and hook == "" and i < 2:
                            samples.append(text)
            row = {
                "template": t["name"],
                "variant": v["label"],
                "errors": errors,
                "max_chars": max(lengths) if lengths else None,
                "median_chars": int(statistics.median(lengths)) if lengths else None,
                "problems": sorted(problems),
                "samples": samples,
            }
            ok = ok and not errors and not problems
            report.append(row)
    return ok, report


def create(session) -> tuple[list[str], list[str]]:
    """Create the missing templates and bring existing ones in line with the file: (created, updated)."""

    from app.campaigns import templates as svc
    from app.cli import _cli_ctx
    from app.models import Template

    spec = json.loads(SOURCE.read_text(encoding="utf-8"))
    ctx = _cli_ctx(session)
    existing = {t.name: t for t in session.scalars(select(Template))}
    created, updated = [], []
    for t in spec["templates"]:
        current = existing.get(t["name"])
        if current is not None:
            changes = []
            if current.body != t["variants"][0]["body"]:
                svc.update_template(session, ctx, current.id, {"body": t["variants"][0]["body"]})
                changes.append("body")
            in_db = {v.label: v for v in svc.variants_of(session, current.id)}
            for v in t["variants"]:
                row = in_db.get(v["label"])
                if row is None:
                    data = {"label": v["label"], "body": v["body"], "weight": 1}
                    svc.add_variant(session, ctx, current, data)
                    changes.append(f"+{v['label']}")
                elif row.body != v["body"]:
                    svc.update_variant(session, ctx, current.id, row.id, {"body": v["body"]})
                    changes.append(v["label"])
            if changes:
                updated.append(f"{t['name']} ({', '.join(changes)})")
            continue
        svc.create_template(
            session,
            ctx,
            {
                "name": t["name"],
                "channel": "whatsapp",
                "purpose": t["purpose"],
                "audience_class": t["audience_class"],
                "body": t["variants"][0]["body"],
                "requires_ai_hook": False,
                "is_active": True,
                "variants": [{"label": v["label"], "body": v["body"], "weight": 1} for v in t["variants"]],
            },
        )
        created.append(t["name"])
    return created, updated


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--create", action="store_true")
    parser.add_argument("--samples", action="store_true", help="print two rendered samples per variant")
    args = parser.parse_args()

    from app.db import session as db_session

    with db_session.SessionLocal() as s:
        ok, report = check(s)
    for row in report:
        status = "OK " if not row["errors"] and not row["problems"] else "FAIL"
        print(
            f"{status} {row['template']} [{row['variant']}] max={row['max_chars']}"
            f" median={row['median_chars']} {row['errors'] or ''} {row['problems'] or ''}"
        )
        if args.samples:
            for text in row["samples"]:
                print("-----\n" + text)
            print("=====")
    if not ok:
        print("CHECK FAILED: nothing written.")
        return 1
    if args.create:
        with db_session.write_session() as s:
            created, updated = create(s)
        print("created:", created or "nothing (all exist)")
        print("updated:", updated or "nothing (all match the file)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
