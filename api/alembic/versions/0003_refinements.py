""": outbound_webhooks.is_local / allow_private; last-contact keys of research_json renamed

Revision ID: 0003
Revises: 0002
Create Date: 2026-10-04 12:00:00

* ``outbound_webhooks.is_local`` (the URL points at this machine or the local network: shown with a warning)
  and ``allow_private`` (the admin allowed a link-local / metadata address), . Existing rows get
  ``is_local`` from their URL.
* ``companies.research_json``: ``last_contact_at`` / ``last_contact_kind`` (operational state, not imported
  research) -> ``_last_contact_at`` / ``_last_contact_kind``; the code still reads the old keys.
"""

from __future__ import annotations

import ipaddress
import json
from collections.abc import Sequence
from urllib.parse import urlparse

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

RENAMES = (("last_contact_at", "_last_contact_at"), ("last_contact_kind", "_last_contact_kind"))


def _is_local(url: str) -> bool:
    host = (urlparse(url or "").hostname or "").lower()
    if host == "localhost" or host.endswith(".localhost") or host.endswith(".local"):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_loopback or ip.is_private or ip.is_link_local


def _companies() -> sa.TableClause:
    return sa.table("companies", sa.column("id", sa.String), sa.column("research_json", sa.JSON))


def _rename_research(pairs: tuple[tuple[str, str], ...]) -> None:
    bind = op.get_bind()
    companies = _companies()
    rows = bind.execute(
        sa.select(companies.c.id, companies.c.research_json).where(
            sa.cast(companies.c.research_json, sa.Text).like("%last_contact_%")
        )
    ).all()
    for company_id, research in rows:
        if isinstance(research, str):
            try:
                research = json.loads(research)
            except ValueError:
                continue
        if not isinstance(research, dict):
            continue
        changed = dict(research)
        for old, new in pairs:
            if old in changed:
                value = changed.pop(old)
                changed.setdefault(new, value)
        if changed != research:
            bind.execute(
                sa.update(companies).where(companies.c.id == company_id).values(research_json=changed)
            )


def upgrade() -> None:
    # op.add_column, not a batch: never rebuild a table that another table references (deliveries cascade)
    op.add_column(
        "outbound_webhooks", sa.Column("is_local", sa.Boolean(), nullable=False, server_default=sa.false())
    )
    op.add_column(
        "outbound_webhooks",
        sa.Column("allow_private", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    bind = op.get_bind()
    hooks = sa.table("outbound_webhooks", sa.column("id", sa.String), sa.column("url", sa.String))
    flags = sa.table("outbound_webhooks", sa.column("id", sa.String), sa.column("is_local", sa.Boolean))
    for hook_id, url in bind.execute(sa.select(hooks.c.id, hooks.c.url)).all():
        if _is_local(url):
            bind.execute(sa.update(flags).where(flags.c.id == hook_id).values(is_local=True))
    _rename_research(RENAMES)


def downgrade() -> None:
    _rename_research(tuple((new, old) for old, new in RENAMES))
    # native ALTER TABLE ... DROP COLUMN (SQLite >= 3.35), never a batch rebuild (see 0002)
    op.execute("ALTER TABLE outbound_webhooks DROP COLUMN allow_private")
    op.execute("ALTER TABLE outbound_webhooks DROP COLUMN is_local")
