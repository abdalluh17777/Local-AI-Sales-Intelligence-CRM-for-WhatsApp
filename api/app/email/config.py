"""SMTP settings, stored in ``data/secrets.json`` under ``smtp`` (next to the session and gateway secrets,
never in the database or a backup of the settings table).

``{"host", "port", "username", "password", "from_name", "from_email", "use_tls"}``. ``use_tls``: port 465 ->
implicit TLS; any other port -> STARTTLS; ``false`` -> plain SMTP (a local relay only).
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

from app.core.config import get_settings

SMTP_KEY = "smtp"
FIELDS = ("host", "port", "username", "password", "from_name", "from_email", "use_tls")
MASK = "********"

_lock = threading.Lock()


def _path() -> Path:
    return get_settings().secrets_path


def _read_all(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def read_smtp() -> dict[str, Any] | None:
    """The SMTP settings, or None when they are missing or incomplete."""

    value = _read_all(_path()).get(SMTP_KEY)
    if not isinstance(value, dict) or not value.get("host") or not value.get("from_email"):
        return None
    out = {k: value.get(k) for k in FIELDS}
    try:
        out["port"] = int(out.get("port") or 587)
    except (TypeError, ValueError):
        out["port"] = 587
    out["use_tls"] = bool(out.get("use_tls", True))
    return out


def write_smtp(value: dict[str, Any] | None) -> None:
    """Replace (or with None remove) the ``smtp`` entry; the other secrets are kept (atomic replace)."""

    path = _path()
    with _lock:
        data = _read_all(path)
        if not data:
            # the file must exist with its other secrets (created at startup); never write a partial file
            from app.core.config import load_secrets

            load_secrets(get_settings())
            data = _read_all(path)
        if value is None:
            data.pop(SMTP_KEY, None)
        else:
            data[SMTP_KEY] = {k: value.get(k) for k in FIELDS}
        tmp = path.with_suffix(f".{os.getpid()}.smtp.tmp")
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)


def masked(value: dict[str, Any] | None) -> dict[str, Any]:
    if value is None:
        return {"configured": False, **{k: None for k in FIELDS}, "has_password": False}
    return {
        "configured": True,
        **{k: value.get(k) for k in FIELDS},
        "password": MASK if value.get("password") else "",
        "has_password": bool(value.get("password")),
    }
