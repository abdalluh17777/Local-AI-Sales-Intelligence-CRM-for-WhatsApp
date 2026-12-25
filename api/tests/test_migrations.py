"""Migration 0002: one head, models == migrated schema, data moved (memory meta, quote meta,
contacts.source) and back on downgrade; the code still reads the old forms."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import text

from app.ai.memory import doc_body, doc_meta
from app.core.config import Settings
from app.db import session as db_session
from app.db.base import Base
from app.models import MemoryDocument
from tests.conftest import make_settings


def _upgrade(settings: Settings, revision: str, engine: Any) -> None:
    cfg = db_session.alembic_config(settings)
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, revision)


def _downgrade(settings: Settings, revision: str, engine: Any) -> None:
    cfg = db_session.alembic_config(settings)
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.downgrade(cfg, revision)


def test_single_head_is_0003(settings: Settings) -> None:
    script = ScriptDirectory.from_config(db_session.alembic_config(settings))
    assert script.get_heads() == ["0003"]  #: webhook flags, last-contact research keys
    assert script.get_revision("0003").down_revision == "0002"
    assert script.get_revision("0002").down_revision == "0001"


def test_models_match_the_migrated_schema(settings: Settings) -> None:
    engine = db_session.make_engine(settings)
    try:
        with engine.connect() as conn:
            ctx = MigrationContext.configure(
                conn,
                opts={
                    "compare_type": False,
                    "include_object": lambda obj, name, type_, reflected, compare_to: (
                        not (type_ == "table" and name and "_fts" in name)
                    ),
                },
            )
            diffs = compare_metadata(ctx, Base.metadata)
    finally:
        engine.dispose()
    assert diffs == []
    with db_session.make_engine(settings).connect() as conn:
        tables = {r[0] for r in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}
    assert {"api_tokens", "outbound_webhooks", "webhook_deliveries"} <= tables


def _seed_0001(conn: Any) -> None:
    now = "2026-10-01 10:00:00"
    meta = {"key": "product/x.md", "priority": 1, "tags": ["pricing"], "origin": "knowledge"}
    body = f"<!-- crm-meta: {json.dumps(meta, ensure_ascii=False)} -->\n# الخطط\nنص"
    conn.execute(
        text(
            "INSERT INTO memory_documents (id, kind, title, body_md, version, is_active, created_at, "
            "updated_at) "
            "VALUES ('M1', 'product', 'الخطط', :body, 1, 1, :now, :now)"
        ),
        {"body": body, "now": now},
    )
    conn.execute(
        text(
            "INSERT INTO companies (id, name, name_normalized, lifecycle_stage, is_archived, created_at, "
            "updated_at)"
            " VALUES ('C1', 'شركة', 'شركه', 'lead', 0, :now, :now)"
        ),
        {"now": now},
    )
    conn.execute(
        text(
            "INSERT INTO deals (id, company_id, title, created_at, updated_at) "
            "VALUES ('D1', 'C1', 'ص', :now, :now)"
        ),
        {"now": now},
    )
    totals = {
        "total_sar": 100.0,
        "vat_rate": 0.15,
        "notes": "ملاحظة",
        "valid_days": 30,
        "issued_on": "2026-10-01",
    }
    conn.execute(
        text(
            "INSERT INTO quotes (id, deal_id, number, totals_json, status, created_at, updated_at) "
            "VALUES ('Q1', 'D1', 'Q-2026-0001', :totals, 'draft', :now, :now)"
        ),
        {"totals": json.dumps(totals, ensure_ascii=False), "now": now},
    )
    for cid, source in (("P1", "import"), ("P2", "manual")):
        conn.execute(
            text(
                "INSERT INTO contacts (id, company_id, full_name, name_normalized, is_decision_maker, "
                "consent_status, created_at, updated_at) "
                "VALUES (:id, 'C1', 'س', 'س', 0, 'unknown', :now, :now)"
            ),
            {"id": cid, "now": now},
        )
        conn.execute(
            text(
                "INSERT INTO contact_channels (id, contact_id, kind, value_raw, is_primary, source, "
                "created_at, "
                "updated_at) VALUES (:id, :cid, 'mobile', '0550000000', 1, :source, :now, :now)"
            ),
            {"id": "CH" + cid, "cid": cid, "source": source, "now": now},
        )


def test_data_is_moved_and_restored(tmp_path: Path) -> None:
    settings = make_settings(tmp_path)
    settings.ensure_dirs()
    engine = db_session.make_engine(settings)
    try:
        _upgrade(settings, "0001", engine)
        with engine.begin() as conn:
            _seed_0001(conn)
        _upgrade(settings, "head", engine)
        with engine.connect() as conn:
            body, meta = conn.execute(text("SELECT body_md, meta_json FROM memory_documents")).one()
            assert body == "# الخطط\nنص" and json.loads(meta)["key"] == "product/x.md"
            totals, qmeta = conn.execute(text("SELECT totals_json, meta_json FROM quotes")).one()
            assert json.loads(qmeta) == {"notes": "ملاحظة", "valid_days": 30, "issued_on": "2026-10-01"}
            assert json.loads(totals) == {"total_sar": 100.0, "vat_rate": 0.15}
            sources = dict(conn.execute(text("SELECT id, source FROM contacts")).all())
            assert sources == {"P1": "import", "P2": None}
        _downgrade(settings, "0001", engine)
        with engine.connect() as conn:
            body = conn.execute(text("SELECT body_md FROM memory_documents")).scalar()
            assert body.startswith("<!-- crm-meta: ") and body.endswith("# الخطط\nنص")
            totals = json.loads(conn.execute(text("SELECT totals_json FROM quotes")).scalar())
            assert totals["notes"] == "ملاحظة" and totals["total_sar"] == 100.0
            cols = {r[1] for r in conn.execute(text("PRAGMA table_info(contacts)"))}
            assert "source" not in cols
        _upgrade(settings, "head", engine)
    finally:
        engine.dispose()


def test_old_memory_form_is_still_read() -> None:
    meta = {"key": "doc/old", "priority": 2, "tags": ["x"]}
    old = MemoryDocument(
        kind="faq",
        title="t",
        body_md=f"<!-- crm-meta: {json.dumps(meta)} -->\nالنص",
        version=1,
        is_active=True,
    )
    assert doc_meta(old)["key"] == "doc/old" and doc_meta(old)["priority"] == 2 and doc_body(old) == "النص"
    new = MemoryDocument(kind="faq", title="t", body_md="النص", meta_json=meta, version=1, is_active=True)
    assert doc_meta(new)["tags"] == ["x"] and doc_body(new) == "النص"
