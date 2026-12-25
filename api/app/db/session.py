"""Engine, sessions, the process-wide write lock and programmatic Alembic migrations."""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from fastapi import Request
from sqlalchemy import Engine, create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import API_DIR, Settings, get_settings

log = logging.getLogger("app.db")

# One API process owns the database: serialising write transactions avoids SQLITE_BUSY between threadpool
# workers. Background jobs (dispatcher, AI jobs) must use ``write_session()`` or hold ``write_lock`` too.
write_lock = threading.Lock()

_engine: Engine | None = None
_session_factory: sessionmaker[Session] | None = None

READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


def _json_serializer(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, default=str)


def make_engine(settings: Settings) -> Engine:
    Path(settings.db_path).parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(
        settings.database_url,
        connect_args={"check_same_thread": False, "timeout": 5},
        json_serializer=_json_serializer,
        pool_pre_ping=False,
    )

    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_connection: Any, _record: Any) -> None:
        # Let SQLAlchemy emit BEGIN itself (transactional DDL, real SERIALIZABLE); PRAGMAs run outside a
        # transaction, otherwise foreign_keys / journal_mode silently do nothing.
        dbapi_connection.isolation_level = None
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA busy_timeout=5000")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.close()

    @event.listens_for(engine, "begin")
    def _on_begin(conn: Any) -> None:
        conn.exec_driver_sql("BEGIN")

    return engine


def configure(settings: Settings | None = None) -> Engine:
    """(Re)create the process engine and session factory for ``settings``."""

    global _engine, _session_factory
    settings = settings or get_settings()
    dispose()
    _engine = make_engine(settings)
    _session_factory = sessionmaker(bind=_engine, expire_on_commit=False, autoflush=True)
    return _engine


def dispose() -> None:
    global _engine, _session_factory
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _session_factory = None


def get_engine() -> Engine:
    if _engine is None:
        configure()
    assert _engine is not None
    return _engine


def SessionLocal() -> Session:  # noqa: N802 - conventional factory name
    if _session_factory is None:
        configure()
    assert _session_factory is not None
    return _session_factory()


def get_db(request: Request) -> Iterator[Session]:
    """FastAPI dependency: one session per request; write requests hold ``write_lock`` for their duration.

    Services commit explicitly; anything not committed is rolled back when the request ends.
    """

    is_write = request.method not in READ_METHODS
    if is_write:
        write_lock.acquire()
    session = SessionLocal()
    try:
        yield session
    except BaseException:
        session.rollback()
        raise
    finally:
        session.close()
        if is_write:
            write_lock.release()


@contextmanager
def read_session() -> Iterator[Session]:
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


@contextmanager
def write_session() -> Iterator[Session]:
    """Session for background writers: holds ``write_lock``, commits on success, rolls back on error."""

    with write_lock:
        session = SessionLocal()
        try:
            yield session
            session.commit()
        except BaseException:
            session.rollback()
            raise
        finally:
            session.close()


def alembic_config(settings: Settings | None = None) -> Any:
    from alembic.config import Config

    settings = settings or get_settings()
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", settings.database_url.replace("%", "%%"))
    cfg.attributes["skip_logging_config"] = True
    return cfg


def run_migrations(settings: Settings | None = None) -> None:
    """``alembic upgrade head`` on the configured database (called at API startup and by the CLI)."""

    from alembic import command

    settings = settings or get_settings()
    cfg = alembic_config(settings)
    with write_lock:
        engine = get_engine()
        with engine.begin() as connection:
            cfg.attributes["connection"] = connection
            command.upgrade(cfg, "head")
    log.info("database at migration head (%s)", settings.db_path)


def current_revision() -> str | None:
    from sqlalchemy import text

    with get_engine().connect() as conn:
        try:
            return conn.execute(text("SELECT version_num FROM alembic_version")).scalar()
        except Exception:  # noqa: BLE001
            return None
