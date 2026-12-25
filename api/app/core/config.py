"""Application settings (environment prefix ``SALESAI_``) and the shared secrets file."""

from __future__ import annotations

import json
import os
import secrets as _secrets
import time
from dataclasses import dataclass
from pathlib import Path

from pydantic import AliasChoices, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

API_DIR = Path(__file__).resolve().parents[2]  # ...\api
DEFAULT_ROOT = API_DIR.parent  # the project folder


class Settings(BaseSettings):
    """Runtime configuration. Paths left empty are derived from ``root`` / ``data_dir``."""

    model_config = SettingsConfigDict(
        env_prefix="SALESAI_", extra="ignore", validate_by_name=True, validate_by_alias=True
    )

    root: Path = DEFAULT_ROOT
    data_dir: Path | None = None
    db_path: Path | None = None
    attachments_dir: Path | None = None
    backups_dir: Path | None = None
    logs_dir: Path | None = None
    knowledge_dir: Path | None = None
    web_dist: Path | None = None
    # where the gateway writes inbound WhatsApp media (gateway\data\media); read by /api/messages/{id}/media
    gateway_media_dir: Path | None = None

    api_port: int = 8820
    gateway_url: str = "http://127.0.0.1:8821"
    ollama_url: str = Field(
        default="http://127.0.0.1:11434",
        validation_alias=AliasChoices("CRM_OLLAMA_URL", "SALESAI_OLLAMA_URL"),
    )
    model: str = Field(default="crm-assistant", validation_alias=AliasChoices("CRM_MODEL", "SALESAI_MODEL"))
    timezone: str = "Asia/Riyadh"
    lan_enabled: bool = False
    session_hours: int = 12

    # Operational switches (tests turn these off).
    write_openapi: bool = True
    log_to_stdout: bool = True
    # True under pytest: no startup call to a gateway (outbox flush, "new secrets" warning), and
    # the test gateway URL (``app.wa.gateway.OFFLINE_URL``) is served by an in-process transport that refuses
    # at once, so a CRM running on this PC is never reached by a test.
    testing: bool = False

    @model_validator(mode="after")
    def _derive_paths(self) -> Settings:
        self.root = Path(self.root)
        if self.data_dir is None:
            self.data_dir = self.root / "data"
        if self.db_path is None:
            self.db_path = self.data_dir / "crm.sqlite"
        if self.attachments_dir is None:
            self.attachments_dir = self.data_dir / "attachments"
        if self.backups_dir is None:
            self.backups_dir = self.data_dir / "backups"
        if self.logs_dir is None:
            self.logs_dir = self.data_dir / "logs"
        if self.knowledge_dir is None:
            self.knowledge_dir = self.root / "knowledge"
        if self.web_dist is None:
            self.web_dist = self.root / "web" / "dist"
        if self.gateway_media_dir is None:
            self.gateway_media_dir = self.root / "gateway" / "data" / "media"
        return self

    @property
    def database_url(self) -> str:
        return f"sqlite+pysqlite:///{Path(self.db_path).as_posix()}"

    @property
    def secrets_path(self) -> Path:
        return Path(self.data_dir) / "secrets.json"

    @property
    def throttle_reset_path(self) -> Path:
        return Path(self.data_dir) / ".login-throttle-reset"

    @property
    def throttle_state_path(self) -> Path:
        return Path(self.data_dir) / "login-throttle.json"

    @property
    def openapi_path(self) -> Path:
        return API_DIR / "openapi.json"

    def ensure_dirs(self) -> None:
        for p in (self.data_dir, self.attachments_dir, self.backups_dir, self.logs_dir):
            Path(p).mkdir(parents=True, exist_ok=True)


_settings: Settings | None = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings()
    return _settings


def set_settings(settings: Settings) -> Settings:
    """Install ``settings`` as the process-wide configuration (used by the app factory and tests)."""

    global _settings
    _settings = settings
    return settings


# --------------------------------------------------------------------------------------------------------
# Secrets: data\secrets.json, shared with the gateway (same schema). Created atomically on first start.
# --------------------------------------------------------------------------------------------------------
SECRET_KEYS = ("session_secret", "gateway_token", "webhook_secret")


@dataclass(frozen=True)
class Secrets:
    session_secret: str
    gateway_token: str
    webhook_secret: str

    def __repr__(self) -> str:  # never leak secrets into logs or tracebacks
        return "Secrets(<redacted>)"


def _new_secrets() -> dict[str, str]:
    return {k: _secrets.token_urlsafe(32) for k in SECRET_KEYS}


def _read_secrets(path: Path) -> dict[str, str] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def load_secrets(settings: Settings | None = None, *, wait_seconds: float = 3.0) -> Secrets:
    """Read ``data/secrets.json``; create it with ``O_CREAT|O_EXCL`` when missing.

    Another process (the gateway) may create the same file concurrently: whoever wins the exclusive create
    writes it, the other re-reads until the JSON is complete. Missing keys are added with an atomic replace.
    """

    settings = settings or get_settings()
    path = settings.secrets_path
    path.parent.mkdir(parents=True, exist_ok=True)
    data: dict[str, str] | None = None
    if not path.exists():
        payload = _new_secrets()
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0), 0o600)
        except FileExistsError:
            pass
        else:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(payload, fh, indent=2)
                fh.flush()
                os.fsync(fh.fileno())
            data = payload
    deadline = time.monotonic() + wait_seconds
    while data is None:
        data = _read_secrets(path)
        if data is None or not data:
            data = None
            if time.monotonic() >= deadline:
                raise RuntimeError(f"secrets file {path} is unreadable or empty")
            time.sleep(0.05)
    missing = [k for k in SECRET_KEYS if not isinstance(data.get(k), str) or not data.get(k)]
    if missing:
        fresh = _new_secrets()
        data = {**data, **{k: fresh[k] for k in missing}}
        tmp = path.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    return Secrets(**{k: data[k] for k in SECRET_KEYS})
