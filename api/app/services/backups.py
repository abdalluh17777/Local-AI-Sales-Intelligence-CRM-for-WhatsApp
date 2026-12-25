"""Backups: consistent SQLite copy (``sqlite3.Connection.backup``) + attachments + knowledge + gateway auth,
zipped with ``backup-manifest.json`` into ``data\\backups\\crm_<YYYY-MM-DD_HHMMSS>.zip`` (Asia/Riyadh time).

* retention: ``settings.backup.keep`` newest zips; optional mirror copy to ``settings.backup.mirror_path``
  (failures become a notification, never an error);
* restore over HTTP only *prepares* ``data\\crm.restored.sqlite`` (the API cannot swap its own open database);
  ``python -m app.cli restore <zip>`` (or ``--prepared``) swaps it while the server is stopped;
* nightly: a background loop checks every 5 minutes whether ``backup.nightly_at`` (HH:MM Riyadh) has passed
  today without a backup and runs one.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import socket
import sqlite3
import tempfile
import zipfile
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from sqlalchemy.orm import Session

from app import __version__
from app.core import plugins
from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.time import RIYADH, now_utc, parse_hhmm
from app.db import session as db_session
from app.services import settings as settings_service
from app.services.notifications import notify

log = logging.getLogger("app.backups")

NAME_RE = re.compile(r"^crm_(\d{4}-\d{2}-\d{2}_\d{6})(?:_\d{2})?\.zip$")
MANIFEST = "backup-manifest.json"
DB_ARCNAME = "crm.sqlite"
NIGHTLY_INTERVAL_SECONDS = 300.0
COUNT_TABLES = (
    "companies",
    "contacts",
    "contact_channels",
    "deals",
    "tasks",
    "activities",
    "messages",
    "imports",
)


@dataclass
class BackupResult:
    path: Path
    manifest: dict[str, Any]
    mirror_path: Path | None = None
    mirror_error: str | None = None
    pruned: list[str] = field(default_factory=list)

    @property
    def name(self) -> str:
        return self.path.name


# --------------------------------------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------------------------------------
def backups_dir(settings: Settings | None = None) -> Path:
    path = Path((settings or get_settings()).backups_dir)
    path.mkdir(parents=True, exist_ok=True)
    return path


def _work_dir(settings: Settings) -> Path:
    path = Path(settings.data_dir) / "cache" / "tmp"
    path.mkdir(parents=True, exist_ok=True)
    return path


def backup_settings(session: Session | None = None) -> dict[str, Any]:
    if session is not None:
        value = settings_service.get_setting(session, "backup")
    else:
        with db_session.read_session() as s:
            value = settings_service.get_setting(s, "backup")
    return value if isinstance(value, dict) else {}


def sqlite_copy(src: Path, dst: Path) -> None:
    """Online, consistent copy of a (WAL) database into a single self-contained file."""

    source = sqlite3.connect(str(src), timeout=30)
    try:
        target = sqlite3.connect(str(dst))
        try:
            source.backup(target)
            target.execute("PRAGMA journal_mode=DELETE")
            target.commit()
        finally:
            target.close()
    finally:
        source.close()


def inspect_sqlite(path: Path) -> dict[str, Any]:
    """Re-open a database file: integrity check, alembic revision and row counts."""

    conn = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        integrity = conn.execute("PRAGMA quick_check").fetchone()[0]
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        revision = None
        if "alembic_version" in tables:
            row = conn.execute("SELECT version_num FROM alembic_version").fetchone()
            revision = row[0] if row else None
        counts = {
            t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in COUNT_TABLES if t in tables
        }
    finally:
        conn.close()
    return {"integrity": integrity, "revision": revision, "counts": counts, "size": path.stat().st_size}


def _add_tree(zf: zipfile.ZipFile, folder: Path, arc_prefix: str, skip: set[Path]) -> int:
    if not folder.is_dir():
        return 0
    count = 0
    for path in sorted(folder.rglob("*")):
        if not path.is_file() or any(path == s or s in path.parents for s in skip):
            continue
        if path.name.startswith(".") and path.suffix == ".part":
            continue
        try:
            zf.write(path, f"{arc_prefix}/{path.relative_to(folder).as_posix()}")
            count += 1
        except OSError:  # a file locked by another process (e.g. WhatsApp auth being written)
            log.warning("backup: skipped unreadable file %s", path)
    return count


def _unique_name(directory: Path, stamp: datetime) -> str:
    base = f"crm_{stamp:%Y-%m-%d_%H%M%S}"
    name = f"{base}.zip"
    i = 1
    while (directory / name).exists():
        name = f"{base}_{i:02d}.zip"
        i += 1
    return name


def name_time(name: str) -> datetime | None:
    m = NAME_RE.match(name)
    if not m:
        return None
    return datetime.strptime(m.group(1), "%Y-%m-%d_%H%M%S").replace(tzinfo=RIYADH)


def _prune(directory: Path, keep: int) -> list[str]:
    files = sorted(
        (p for p in directory.glob("crm_*.zip") if NAME_RE.match(p.name)), key=lambda p: p.name, reverse=True
    )
    removed = []
    for old in files[max(1, keep) :]:
        try:
            old.unlink()
            removed.append(old.name)
        except OSError:
            log.warning("backup retention: could not delete %s", old)
    return removed


def _notify_failure(session: Session | None, title: str, body: str) -> None:
    try:
        if session is not None:
            notify(session, None, "backup.mirror_failed", title, body, "/settings/backup")
        else:
            with db_session.write_session() as s:
                notify(s, None, "backup.mirror_failed", title, body, "/settings/backup")
    except Exception:  # notification is best effort
        log.exception("could not record the backup notification")


AUTH_PREFIX = "gateway/auth/"


def mirror_copy(source: Path, target: Path, *, include_auth: bool = False) -> None:
    """Copy a backup zip to the mirror folder. The WhatsApp session keys (``gateway/auth``) stay in the local
    zips (a restore then needs no new QR) but are left out of the mirror unless ``backup.mirror_include_auth``
    is true: a mirror usually sits on a shared or removable drive, and those keys let anyone send as the
    number."""

    if include_auth:
        shutil.copy2(source, target)
        return
    part = target.with_name(target.name + ".part")
    try:
        with zipfile.ZipFile(source) as src, zipfile.ZipFile(part, "w") as dst:
            for info in src.infolist():
                if info.filename.startswith(AUTH_PREFIX):
                    continue
                if info.filename == MANIFEST:
                    manifest = json.loads(src.read(info).decode("utf-8"))
                    manifest.setdefault("includes", {})["gateway_auth"] = 0
                    manifest["mirror_excluded"] = [AUTH_PREFIX.rstrip("/")]
                    dst.writestr(info, json.dumps(manifest, ensure_ascii=False, indent=2))
                    continue
                with src.open(info) as fsrc, dst.open(info, "w") as fdst:
                    shutil.copyfileobj(fsrc, fdst, 1 << 20)
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)


# --------------------------------------------------------------------------------------------------------
# Create / list
# --------------------------------------------------------------------------------------------------------
def create(
    reason: str = "manual", session: Session | None = None, settings: Settings | None = None
) -> BackupResult:
    """Write a verified backup zip. ``session`` (optional) is used to read settings and record notifications;
    never call this while holding a SQLite write transaction that should be part of the copy."""

    settings = settings or get_settings()
    opts = backup_settings(session)
    directory = backups_dir(settings)
    local_now = now_utc().astimezone(RIYADH)
    name = _unique_name(directory, local_now)
    target = directory / name
    with tempfile.TemporaryDirectory(dir=_work_dir(settings)) as tmp:
        db_copy = Path(tmp) / DB_ARCNAME
        sqlite_copy(Path(settings.db_path), db_copy)
        db_info = inspect_sqlite(db_copy)
        if db_info["integrity"] != "ok":
            raise AppError("backup_invalid", "النسخة الاحتياطية لم تجتز فحص السلامة", 500, db_info)
        part = target.with_name(target.name + ".part")
        skip = {Path(settings.backups_dir).resolve()}
        includes: dict[str, int] = {}
        try:
            with zipfile.ZipFile(part, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
                zf.write(db_copy, DB_ARCNAME)
                includes["attachments"] = _add_tree(zf, Path(settings.attachments_dir), "attachments", skip)
                includes["knowledge"] = _add_tree(zf, Path(settings.knowledge_dir), "knowledge", skip)
                includes["gateway_auth"] = _add_tree(
                    zf, Path(settings.root) / "gateway" / "auth", "gateway/auth", skip
                )
                manifest = {
                    "format": 1,
                    "app": "salesai",
                    "app_version": __version__,
                    "reason": reason,
                    "created_at": now_utc().isoformat(),
                    "created_at_riyadh": local_now.isoformat(),
                    "db": {"file": DB_ARCNAME, **db_info},
                    "includes": includes,
                    "source": {"db_path": str(settings.db_path), "data_dir": str(settings.data_dir)},
                }
                zf.writestr(MANIFEST, json.dumps(manifest, ensure_ascii=False, indent=2))
            with zipfile.ZipFile(part) as zf:  # re-open: the archive must be readable end to end
                bad = zf.testzip()
                if bad is not None:
                    raise AppError("backup_invalid", "ملف النسخة الاحتياطية تالف", 500, {"member": bad})
            os.replace(part, target)
        finally:
            part.unlink(missing_ok=True)
    result = BackupResult(path=target, manifest=manifest)
    keep = int(opts.get("keep") or 30)
    result.pruned = _prune(directory, keep)
    mirror = str(opts.get("mirror_path") or "").strip()
    if mirror:
        try:
            mirror_dir = Path(mirror)
            mirror_dir.mkdir(parents=True, exist_ok=True)
            mirror_copy(target, mirror_dir / name, include_auth=bool(opts.get("mirror_include_auth")))
            _prune(mirror_dir, keep)
            result.mirror_path = mirror_dir / name
        except (OSError, zipfile.BadZipFile) as exc:
            result.mirror_error = str(exc)
            log.warning("backup mirror copy to %s failed: %s", mirror, exc)
            _notify_failure(session, "تعذر نسخ النسخة الاحتياطية إلى المسار البديل", f"{mirror}: {exc}")
    log.info("backup created: %s (%s)", target, reason)
    return result


def read_manifest(path: Path) -> dict[str, Any] | None:
    try:
        with zipfile.ZipFile(path) as zf:
            return json.loads(zf.read(MANIFEST).decode("utf-8"))
    except (OSError, KeyError, ValueError, zipfile.BadZipFile):
        return None


def list_backups(settings: Settings | None = None) -> list[dict[str, Any]]:
    directory = backups_dir(settings)
    out = []
    for path in sorted(directory.glob("crm_*.zip"), key=lambda p: p.name, reverse=True):
        if not NAME_RE.match(path.name):
            continue
        manifest = read_manifest(path)
        stamp = name_time(path.name) or datetime.fromtimestamp(path.stat().st_mtime, UTC)
        out.append(
            {
                "name": path.name,
                "size": path.stat().st_size,
                "created_at": stamp,
                "reason": (manifest or {}).get("reason"),
                "manifest": manifest,
            }
        )
    return out


def get_path(name: str, settings: Settings | None = None) -> Path:
    if not NAME_RE.match(name or ""):
        raise AppError("not_found", "النسخة الاحتياطية غير موجودة", 404, {"name": name})
    path = backups_dir(settings) / name
    if not path.is_file():
        raise AppError("not_found", "النسخة الاحتياطية غير موجودة", 404, {"name": name})
    return path


# --------------------------------------------------------------------------------------------------------
# Restore
# --------------------------------------------------------------------------------------------------------
def extract_db(zip_path: Path, destination: Path, settings: Settings | None = None) -> dict[str, Any]:
    """Extract and verify the database of a backup zip into ``destination`` (atomic replace)."""

    settings = settings or get_settings()
    try:
        with zipfile.ZipFile(zip_path) as zf:
            if DB_ARCNAME not in zf.namelist():
                raise AppError("backup_invalid", "الملف لا يحتوي على قاعدة بيانات", 422)
            with tempfile.TemporaryDirectory(dir=_work_dir(settings)) as tmp:
                tmp_db = Path(tmp) / DB_ARCNAME
                with zf.open(DB_ARCNAME) as src, open(tmp_db, "wb") as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
                info = inspect_sqlite(tmp_db)
                if info["integrity"] != "ok":
                    raise AppError(
                        "backup_invalid", "قاعدة البيانات في النسخة لم تجتز فحص السلامة", 422, info
                    )
                destination.parent.mkdir(parents=True, exist_ok=True)
                part = destination.with_name(destination.name + ".part")
                shutil.copyfile(tmp_db, part)
                os.replace(part, destination)
    except zipfile.BadZipFile as exc:
        raise AppError("backup_invalid", "ملف النسخة الاحتياطية تالف", 422) from exc
    return info


RESTORE_STEPS = [
    "أوقف الخادم (أغلق نافذة START_CRM أو أوقف خدمة الواجهة البرمجية).",
    "شغّل من مجلد api: uv run python -m app.cli restore --prepared",
    "شغّل الخادم من جديد (START_CRM.bat) وتحقق من الصفحة /health.",
]


def prepare_restore(
    name: str, session: Session | None = None, settings: Settings | None = None
) -> dict[str, Any]:
    settings = settings or get_settings()
    source = get_path(name, settings)
    safety = create("pre-restore", session=session, settings=settings)
    restored = Path(settings.data_dir) / "crm.restored.sqlite"
    info = extract_db(source, restored, settings)
    return {
        "restored_db": str(restored),
        "safety_backup": safety.name,
        "manifest": read_manifest(source),
        "integrity": info["integrity"],
        "instructions_ar": (
            "تم تجهيز قاعدة البيانات المستعادة وحفظ نسخة أمان من الحالية. "
            "لا يمكن للخادم استبدال قاعدة بياناته وهي مفتوحة: "
            "أوقف الخادم ثم نفّذ أمر الاستعادة، ثم شغّله من جديد."
        ),
        "steps": RESTORE_STEPS,
    }


def server_running(settings: Settings | None = None) -> bool:
    settings = settings or get_settings()
    try:
        with socket.create_connection(("127.0.0.1", int(settings.api_port)), timeout=0.5):
            return True
    except OSError:
        return False


def apply_restore(
    zip_path: Path | None, settings: Settings | None = None, *, prepared: bool = False, force: bool = False
) -> dict[str, Any]:
    """Swap the live database for a backup (server must be stopped). Used by ``python -m app.cli restore``."""

    settings = settings or get_settings()
    if server_running(settings) and not force:
        raise AppError("server_running", "أوقف الخادم قبل الاستعادة", 409, {"port": settings.api_port})
    db_path = Path(settings.db_path)
    staged = Path(settings.data_dir) / "crm.restoring.sqlite"
    if prepared:
        source = Path(settings.data_dir) / "crm.restored.sqlite"
        if not source.is_file():
            raise AppError("not_found", "لا توجد قاعدة بيانات مجهزة للاستعادة", 404, {"path": str(source)})
        info = inspect_sqlite(source)
        if info["integrity"] != "ok":
            raise AppError("backup_invalid", "قاعدة البيانات المجهزة لم تجتز فحص السلامة", 422, info)
        shutil.copyfile(source, staged)
    else:
        if zip_path is None or not Path(zip_path).is_file():
            raise AppError("not_found", "ملف النسخة الاحتياطية غير موجود", 404, {"path": str(zip_path)})
        info = extract_db(Path(zip_path), staged, settings)
    safety: BackupResult | None = None
    if db_path.exists():
        db_session.configure(settings)
        safety = create("pre-restore", settings=settings)
        db_session.dispose()
        conn = sqlite3.connect(str(db_path))
        try:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            conn.close()
    for suffix in ("-wal", "-shm"):
        Path(str(db_path) + suffix).unlink(missing_ok=True)
    os.replace(staged, db_path)
    restored_files = 0
    if zip_path is not None and not prepared:
        attachments = Path(settings.attachments_dir).resolve()
        with zipfile.ZipFile(zip_path) as zf:
            for member in zf.namelist():
                if not member.startswith("attachments/") or member.endswith("/"):
                    continue
                target = (attachments / member[len("attachments/") :]).resolve()
                if attachments not in target.parents:
                    continue  # zip-slip guard
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(member) as src, open(target, "wb") as dst:
                    shutil.copyfileobj(src, dst)
                restored_files += 1
    if prepared:
        (Path(settings.data_dir) / "crm.restored.sqlite").unlink(missing_ok=True)
    # bring the restored file to the current schema and rebuild search
    db_session.configure(settings)
    db_session.run_migrations(settings)
    from app.db import fts

    with db_session.write_session() as s:
        counts = fts.rebuild_all(s)
    db_session.dispose()
    return {
        "db_path": str(db_path),
        "safety_backup": safety.name if safety else None,
        "integrity": info["integrity"],
        "counts": info.get("counts"),
        "attachments_restored": restored_files,
        "fts": counts,
    }


# --------------------------------------------------------------------------------------------------------
# Nightly
# --------------------------------------------------------------------------------------------------------
def nightly_due(now: datetime, nightly_at: str, existing: list[str]) -> bool:
    """True when today's ``nightly_at`` (Riyadh) has passed and no backup was taken since then."""

    local = now.astimezone(RIYADH)
    at = parse_hhmm(nightly_at or "02:00")
    scheduled = local.replace(hour=at.hour, minute=at.minute, second=0, microsecond=0)
    if local < scheduled:
        return False
    for name in existing:
        stamp = name_time(name)
        if stamp is not None and stamp >= scheduled:
            return False
    return True


def run_nightly_if_due(now: datetime | None = None, settings: Settings | None = None) -> BackupResult | None:
    settings = settings or get_settings()
    opts = backup_settings()
    names = [p.name for p in backups_dir(settings).glob("crm_*.zip")]
    if not nightly_due(now or now_utc(), str(opts.get("nightly_at") or "02:00"), names):
        return None
    return create("nightly", settings=settings)


async def _nightly_loop(interval: float) -> None:
    while True:
        await asyncio.sleep(interval)
        try:
            await asyncio.to_thread(run_nightly_if_due)
        except Exception:  # keep the loop alive
            log.exception("nightly backup failed")


@plugins.on_startup
async def _start_nightly(app: FastAPI) -> None:
    tasks = getattr(app.state, "background_tasks", None)
    if tasks is None:
        tasks = app.state.background_tasks = []
    tasks.append(asyncio.create_task(_nightly_loop(NIGHTLY_INTERVAL_SECONDS), name="nightly-backup"))
