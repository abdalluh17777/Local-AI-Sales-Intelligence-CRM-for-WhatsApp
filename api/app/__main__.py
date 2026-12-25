"""``python -m app``: run the API with uvicorn on ``api_port``.

Binds 127.0.0.1 unless the ``lan_enabled`` setting (or ``SALESAI_LAN_ENABLED=1``) is true, then 0.0.0.0.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from app.core.config import Settings, get_settings


def lan_enabled(settings: Settings) -> bool:
    if settings.lan_enabled:
        return True
    db = Path(settings.db_path)
    if not db.exists():
        return False
    try:
        conn = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True, timeout=2)
        try:
            row = conn.execute("SELECT value_json FROM settings WHERE key = 'lan_enabled'").fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return False
    if row is None or row[0] is None:
        return False
    try:
        return json.loads(row[0]) is True
    except (TypeError, ValueError):
        return False


def bind_host(settings: Settings) -> str:
    return "0.0.0.0" if lan_enabled(settings) else "127.0.0.1"


def main() -> None:
    import uvicorn

    settings = get_settings()
    uvicorn.run(
        "app.main:app",
        host=bind_host(settings),
        port=settings.api_port,
        workers=1,
        log_config=None,
        access_log=False,
        proxy_headers=False,
    )


if __name__ == "__main__":
    main()
