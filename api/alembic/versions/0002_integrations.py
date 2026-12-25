"""API tokens, outbound webhooks and their deliveries; meta_json on memory documents and quotes,
contacts.source, audit_log.actor_label

Revision ID: 0002
Revises: 0001
Create Date: 2026-10-04 09:00:00

Data moved by this revision (the code still reads the old forms, so a database restored from an older backup
works before and after it is migrated):

* ``memory_documents``: the ``<!-- crm-meta: {...} -->`` first line of ``body_md`` -> ``meta_json``;
* ``quotes``: ``notes``, ``valid_days``, ``issued_on``, ``valid_until`` from ``totals_json`` -> ``meta_json``;
* ``contacts.source``: ``import`` for contacts whose channels came from an import.
"""

from __future__ import annotations

import json
import re
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

META_RE = re.compile(r"^<!-- crm-meta: (\{.*?\}) -->\n?", re.S)
QUOTE_META_KEYS = ("notes", "valid_days", "issued_on", "valid_until")


def _base_columns() -> list[sa.Column]:
    return [
        sa.Column("id", sa.String(length=26), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    ]


def _docs_table() -> sa.TableClause:
    return sa.table(
        "memory_documents",
        sa.column("id", sa.String),
        sa.column("body_md", sa.Text),
        sa.column("meta_json", sa.JSON),
    )


def _quotes_table() -> sa.TableClause:
    return sa.table(
        "quotes",
        sa.column("id", sa.String),
        sa.column("totals_json", sa.JSON),
        sa.column("meta_json", sa.JSON),
    )


def upgrade() -> None:
    op.create_table(
        "api_tokens",
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("token_prefix", sa.String(length=16), nullable=True),
        sa.Column("scopes_json", sa.JSON(), nullable=True),
        sa.Column("created_by", sa.String(length=26), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        *_base_columns(),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_api_tokens_created_by_users"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_api_tokens")),
    )
    with op.batch_alter_table("api_tokens", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_api_tokens_created_by"), ["created_by"], unique=False)
        batch_op.create_index(batch_op.f("ix_api_tokens_token_hash"), ["token_hash"], unique=True)

    op.create_table(
        "outbound_webhooks",
        sa.Column("url", sa.String(length=500), nullable=False),
        sa.Column("secret", sa.String(length=100), nullable=False),
        sa.Column("events_json", sa.JSON(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_by", sa.String(length=26), nullable=True),
        sa.Column("last_status", sa.String(length=100), nullable=True),
        sa.Column("last_delivered_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("failures", sa.Integer(), nullable=False),
        *_base_columns(),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_outbound_webhooks_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_outbound_webhooks")),
    )
    with op.batch_alter_table("outbound_webhooks", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_outbound_webhooks_created_by"), ["created_by"], unique=False)

    op.create_table(
        "webhook_deliveries",
        sa.Column("webhook_id", sa.String(length=26), nullable=False),
        sa.Column("event", sa.String(length=60), nullable=False),
        sa.Column("payload_json", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("response_code", sa.Integer(), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
        *_base_columns(),
        sa.ForeignKeyConstraint(
            ["webhook_id"],
            ["outbound_webhooks.id"],
            name=op.f("fk_webhook_deliveries_webhook_id_outbound_webhooks"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_webhook_deliveries")),
    )
    with op.batch_alter_table("webhook_deliveries", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_webhook_deliveries_event"), ["event"], unique=False)
        batch_op.create_index(
            batch_op.f("ix_webhook_deliveries_next_attempt_at"), ["next_attempt_at"], unique=False
        )
        batch_op.create_index(batch_op.f("ix_webhook_deliveries_status"), ["status"], unique=False)
        batch_op.create_index(batch_op.f("ix_webhook_deliveries_webhook_id"), ["webhook_id"], unique=False)

    # ---- columns the earlier packages worked around (plain ALTER TABLE ADD COLUMN on SQLite) ----------------
    # op.add_column, not a batch: never rebuild tables that other tables reference (cascades)
    op.add_column("memory_documents", sa.Column("meta_json", sa.JSON(), nullable=True))
    op.add_column("quotes", sa.Column("meta_json", sa.JSON(), nullable=True))
    op.add_column("contacts", sa.Column("source", sa.String(length=100), nullable=True))
    op.add_column("audit_log", sa.Column("actor_label", sa.String(length=100), nullable=True))

    _move_memory_meta()
    _move_quote_meta()
    op.execute(
        "UPDATE contacts SET source = 'import' WHERE source IS NULL AND id IN "
        "(SELECT contact_id FROM contact_channels WHERE source = 'import')"
    )


def _move_memory_meta() -> None:
    bind = op.get_bind()
    docs = _docs_table()
    rows = bind.execute(
        sa.select(docs.c.id, docs.c.body_md).where(docs.c.body_md.like("<!-- crm-meta:%"))
    ).all()
    for doc_id, body in rows:
        m = META_RE.match(body or "")
        if not m:
            continue
        try:
            meta = json.loads(m.group(1))
        except ValueError:
            continue
        if not isinstance(meta, dict):
            continue
        bind.execute(
            sa.update(docs).where(docs.c.id == doc_id).values(meta_json=meta, body_md=(body or "")[m.end() :])
        )


def _move_quote_meta() -> None:
    bind = op.get_bind()
    quotes = _quotes_table()
    for quote_id, totals in bind.execute(sa.select(quotes.c.id, quotes.c.totals_json)).all():
        if not isinstance(totals, dict):
            continue
        meta = {k: totals[k] for k in QUOTE_META_KEYS if k in totals}
        if not meta:
            continue
        rest = {k: v for k, v in totals.items() if k not in QUOTE_META_KEYS}
        bind.execute(
            sa.update(quotes).where(quotes.c.id == quote_id).values(meta_json=meta, totals_json=rest)
        )


def downgrade() -> None:
    bind = op.get_bind()
    docs = _docs_table()
    for doc_id, body, meta in bind.execute(sa.select(docs.c.id, docs.c.body_md, docs.c.meta_json)).all():
        if isinstance(meta, dict) and meta and not (body or "").startswith("<!-- crm-meta:"):
            clean = {k: v for k, v in meta.items() if v not in (None, "", [])}
            line = f"<!-- crm-meta: {json.dumps(clean, ensure_ascii=False, sort_keys=True)} -->\n"
            bind.execute(sa.update(docs).where(docs.c.id == doc_id).values(body_md=line + (body or "")))
    quotes = _quotes_table()
    for quote_id, totals, meta in bind.execute(
        sa.select(quotes.c.id, quotes.c.totals_json, quotes.c.meta_json)
    ).all():
        if isinstance(meta, dict) and meta:
            merged = {**(totals if isinstance(totals, dict) else {}), **meta}
            bind.execute(sa.update(quotes).where(quotes.c.id == quote_id).values(totals_json=merged))

    # Native ALTER TABLE ... DROP COLUMN (SQLite >= 3.35), never a batch table rebuild: rebuilding ``contacts``
    # drops the old table, and with foreign keys on that would cascade-delete every contact channel.
    for table, column in (
        ("audit_log", "actor_label"),
        ("contacts", "source"),
        ("quotes", "meta_json"),
        ("memory_documents", "meta_json"),
    ):
        op.execute(f"ALTER TABLE {table} DROP COLUMN {column}")

    with op.batch_alter_table("webhook_deliveries", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_webhook_deliveries_webhook_id"))
        batch_op.drop_index(batch_op.f("ix_webhook_deliveries_status"))
        batch_op.drop_index(batch_op.f("ix_webhook_deliveries_next_attempt_at"))
        batch_op.drop_index(batch_op.f("ix_webhook_deliveries_event"))
    op.drop_table("webhook_deliveries")
    with op.batch_alter_table("outbound_webhooks", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_outbound_webhooks_created_by"))
    op.drop_table("outbound_webhooks")
    with op.batch_alter_table("api_tokens", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_api_tokens_token_hash"))
        batch_op.drop_index(batch_op.f("ix_api_tokens_created_by"))
    op.drop_table("api_tokens")
