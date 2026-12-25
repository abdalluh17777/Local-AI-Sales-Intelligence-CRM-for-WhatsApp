"""Alembic environment: database URL from app settings, SQLite batch mode, app models as metadata."""

from __future__ import annotations

from logging.config import fileConfig
from typing import Any

from alembic import context

import app.models  # noqa: F401  (registers every table on Base.metadata)
from app.core.config import get_settings
from app.db.base import Base, UTCDateTime

config = context.config

if config.config_file_name is not None and not config.attributes.get("skip_logging_config"):
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = Base.metadata


def _url() -> str:
    return config.get_main_option("sqlalchemy.url") or get_settings().database_url


def render_item(type_: str, obj: Any, autogen_context: Any) -> str | bool:
    # Freeze the app's UTCDateTime decorator as a plain timezone-aware DateTime in migration scripts.
    if type_ == "type" and isinstance(obj, UTCDateTime):
        return "sa.DateTime(timezone=True)"
    return False


def include_object(obj: Any, name: str | None, type_: str, reflected: bool, compare_to: Any) -> bool:
    # FTS5 virtual tables and their shadow tables are managed with raw SQL in the migrations.
    if type_ == "table" and name and "_fts" in name:
        return False
    return True


COMMON = dict(
    target_metadata=target_metadata,
    render_as_batch=True,
    render_item=render_item,
    include_object=include_object,
    compare_type=True,
)


def run_migrations_offline() -> None:
    context.configure(url=_url(), literal_binds=True, dialect_opts={"paramstyle": "named"}, **COMMON)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connection = config.attributes.get("connection")
    if connection is not None:
        context.configure(connection=connection, **COMMON)
        with context.begin_transaction():
            context.run_migrations()
        return

    from app.core.config import Settings
    from app.db.session import make_engine

    url = _url()
    settings = get_settings()
    if url != settings.database_url:
        settings = Settings(db_path=url.split("///", 1)[1])
    engine = make_engine(settings)
    try:
        with engine.connect() as conn:
            context.configure(connection=conn, **COMMON)
            with context.begin_transaction():
                context.run_migrations()
            conn.commit()
    finally:
        engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
