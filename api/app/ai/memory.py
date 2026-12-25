"""Team memory (SPEC sections 8 and 16): the ``knowledge\\`` seed importer, versioned documents, company
notes.

The per-document metadata the bundler needs (stable key, priority, tags, origin, the hash of the seed file
it came from) lives in ``memory_documents.meta_json`` (migration 0002). Rows written before that migration
kept it in a single leading HTML comment of ``body_md``; that form is still read (and stripped from the
body)::

    <!-- crm-meta: {"key": "product/20-plans-and-pricing.md", "priority": 1, "tags": ["pricing"], ...} -->

The API exposes the values as fields. Every version of a document is one row with the
same ``key``; only the newest version is active (deleting a document deactivates all of its versions).

The bundler lives in :mod:`app.ai.bundler`; ``build_bundle`` is re-exported here for the contract.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

import yaml
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, object_session

from app.core.deps import Ctx
from app.core.errors import AppError
from app.core.ids import new_id
from app.core.normalize import normalize_arabic
from app.models.ai import MemoryDocument
from app.models.companies import Company
from app.models.enums import MemoryKind
from app.services import audit

log = logging.getLogger("app.ai.memory")

META_RE = re.compile(r"^<!-- crm-meta: (\{.*?\}) -->\n?", re.S)
FRONTMATTER_RE = re.compile(r"^---[ \t]*\n(.*?)\n---[ \t]*(?:\n|$)", re.S)
KINDS = {k.value for k in MemoryKind}
MEMORY_FIELDS = ("kind", "company_id", "title", "version", "is_active", "source_url", "verified_on")


# --------------------------------------------------------------------------------------------------------
# Metadata in body_md
# --------------------------------------------------------------------------------------------------------
def split_meta(body_md: str | None) -> tuple[dict[str, Any], str]:
    text = body_md or ""
    m = META_RE.match(text)
    if not m:
        return {}, text
    try:
        meta = json.loads(m.group(1))
    except ValueError:
        meta = {}
    return (meta if isinstance(meta, dict) else {}), text[m.end() :]


def clean_meta(meta: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in meta.items() if v not in (None, "", [])}


def join_meta(meta: dict[str, Any], body: str) -> str:
    """The pre-0002 form (first-line comment); kept for tools that still produce it."""

    return f"<!-- crm-meta: {json.dumps(clean_meta(meta), ensure_ascii=False, sort_keys=True)} -->\n{body}"


def set_meta(doc: MemoryDocument, meta: dict[str, Any], body: str | None = None) -> None:
    """Store ``meta`` in ``meta_json`` and the plain body (an old first-line comment is dropped)."""

    doc.body_md = doc_body(doc) if body is None else body
    doc.meta_json = clean_meta(meta)


def doc_meta(doc: MemoryDocument) -> dict[str, Any]:
    stored = getattr(doc, "meta_json", None)
    if isinstance(stored, dict) and stored:
        meta = dict(stored)
    else:
        meta, _ = split_meta(doc.body_md)
    meta.setdefault("key", f"doc/{doc.id}")
    meta.setdefault("priority", 3)
    meta.setdefault("tags", [])
    meta.setdefault("origin", "user")
    return meta


def doc_body(doc: MemoryDocument) -> str:
    return split_meta(doc.body_md)[1]


def clean_tags(tags: Any) -> list[str]:
    if isinstance(tags, str):
        tags = [t for t in re.split(r"[,،]", tags)]
    out: list[str] = []
    for t in tags or []:
        t = str(t).strip()
        if t and t not in out:
            out.append(t[:60])
    return out[:40]


# --------------------------------------------------------------------------------------------------------
# Seed files
# --------------------------------------------------------------------------------------------------------
@dataclass
class SeedFile:
    key: str
    path: Path
    kind: str
    title: str
    body: str
    source_url: str | None
    verified_on: date | None
    priority: int
    tags: list[str]
    sha256: str
    extra: dict[str, Any] = field(default_factory=dict)


def _to_date(value: Any) -> date | None:
    if isinstance(value, date):
        return value
    if isinstance(value, str) and value.strip():
        try:
            return date.fromisoformat(value.strip()[:10])
        except ValueError:
            return None
    return None


def parse_seed_file(path: Path, root: Path) -> SeedFile | None:
    """Parse one ``.md`` file; ``None`` when it has no YAML frontmatter (e.g. README.md)."""

    raw = path.read_bytes()
    text = raw.decode("utf-8-sig").replace("\r\n", "\n")
    m = FRONTMATTER_RE.match(text)
    if not m:
        return None
    meta = yaml.safe_load(m.group(1)) or {}
    if not isinstance(meta, dict):
        raise ValueError("frontmatter is not a mapping")
    kind = str(meta.get("kind") or "").strip()
    if kind not in KINDS or kind == MemoryKind.company_note:
        raise ValueError(f"unknown kind {kind!r}")
    title = str(meta.get("title") or "").strip() or path.stem
    try:
        priority = int(meta.get("priority") or 3)
    except (TypeError, ValueError):
        priority = 3
    source_url = str(meta.get("source_url") or "").strip() or None
    return SeedFile(
        key=path.relative_to(root).as_posix(),
        path=path,
        kind=kind,
        title=title[:300],
        body=text[m.end() :].lstrip("\n"),
        source_url=source_url,
        verified_on=_to_date(meta.get("verified_on")),
        priority=min(5, max(1, priority)),
        tags=clean_tags(meta.get("tags")),
        sha256=hashlib.sha256(raw).hexdigest(),
    )


def scan_knowledge(root: Path) -> tuple[list[SeedFile], list[str], list[dict[str, str]]]:
    """Every ``*.md`` under ``root``: (parsed files, skipped keys without frontmatter, errors)."""

    files: list[SeedFile] = []
    skipped: list[str] = []
    errors: list[dict[str, str]] = []
    if not root.is_dir():
        return files, skipped, errors
    for path in sorted(root.rglob("*.md")):
        key = path.relative_to(root).as_posix()
        try:
            parsed = parse_seed_file(path, root)
        except (OSError, ValueError, yaml.YAMLError) as exc:
            errors.append({"key": key, "error": str(exc)[:300]})
            continue
        if parsed is None:
            skipped.append(key)
        else:
            files.append(parsed)
    return files, skipped, errors


def _seed_meta(seed: SeedFile) -> dict[str, Any]:
    return {
        "key": seed.key,
        "priority": seed.priority,
        "tags": seed.tags,
        "origin": "knowledge",
        "path": seed.key,
        "file_sha256": seed.sha256,
    }


def _latest_by_key(session: Session) -> dict[str, MemoryDocument]:
    latest: dict[str, MemoryDocument] = {}
    for doc in session.scalars(select(MemoryDocument).where(MemoryDocument.company_id.is_(None))):
        key = doc_meta(doc)["key"]
        cur = latest.get(key)
        if cur is None or doc.version > cur.version:
            latest[key] = doc
    return latest


def _versions(session: Session, key: str, company_id: str | None = None) -> list[MemoryDocument]:
    stmt = select(MemoryDocument)
    stmt = (
        stmt.where(MemoryDocument.company_id == company_id)
        if company_id
        else stmt.where(MemoryDocument.company_id.is_(None))
    )
    like = '%"key": ' + json.dumps(key, ensure_ascii=False) + "%"
    found = or_(
        func.json_extract(MemoryDocument.meta_json, "$.key") == key,
        MemoryDocument.body_md.like(like),  # rows written before migration 0002
    )
    rows = [d for d in session.scalars(stmt.where(found)) if doc_meta(d)["key"] == key]
    if not rows and key.startswith("doc/"):
        row = session.get(MemoryDocument, key[4:])
        rows = [row] if row is not None else []
    return sorted(rows, key=lambda d: d.version, reverse=True)


def import_knowledge(session: Session, root: Path, *, actor_user_id: str | None = None) -> dict[str, Any]:
    """Import or re-import the seed. New file -> version 1; changed file (its hash differs from the one the
    newest version was built from) -> new active version, older ones inactive; unchanged -> untouched; removed
    file -> every version inactive; a removed file that comes back unchanged is re-activated."""

    files, skipped, errors = scan_knowledge(Path(root))
    latest = _latest_by_key(session)
    report: dict[str, Any] = {
        "root": str(root),
        "files": len(files),
        "created": [],
        "updated": [],
        "reactivated": [],
        "unchanged": 0,
        "deactivated": [],
        "skipped": skipped,
        "errors": errors,
    }
    seen: set[str] = set()
    for seed in files:
        seen.add(seed.key)
        current = latest.get(seed.key)
        meta = _seed_meta(seed)
        if current is None:
            session.add(
                MemoryDocument(
                    kind=seed.kind,
                    title=seed.title,
                    body_md=seed.body,
                    meta_json=clean_meta(meta),
                    version=1,
                    is_active=True,
                    source_url=seed.source_url,
                    verified_on=seed.verified_on,
                    created_by=actor_user_id,
                    updated_by=actor_user_id,
                )
            )
            report["created"].append(seed.key)
            continue
        cur_meta = doc_meta(current)
        if cur_meta.get("file_sha256") == seed.sha256:
            if not current.is_active and current.updated_by is None and cur_meta.get("removed"):
                current.is_active = True
                set_meta(current, {**cur_meta, "removed": None})
                report["reactivated"].append(seed.key)
            else:
                report["unchanged"] += 1
            continue
        for old in _versions(session, seed.key):
            old.is_active = False
        session.add(
            MemoryDocument(
                kind=seed.kind,
                title=seed.title,
                body_md=seed.body,
                meta_json=clean_meta(meta),
                version=current.version + 1,
                is_active=True,
                source_url=seed.source_url,
                verified_on=seed.verified_on,
                created_by=actor_user_id,
                updated_by=actor_user_id,
            )
        )
        report["updated"].append(seed.key)
    for key, doc in latest.items():
        meta = doc_meta(doc)
        if meta.get("origin") != "knowledge" or key in seen:
            continue
        if doc.is_active or not meta.get("removed"):
            for old in _versions(session, key):
                old.is_active = False
                old.updated_by = None
            set_meta(doc, {**meta, "removed": True})
            report["deactivated"].append(key)
    session.flush()
    return report


def import_if_empty(session: Session, root: Path) -> dict[str, Any] | None:
    count = session.scalar(select(func.count(MemoryDocument.id))) or 0
    if count:
        return None
    if not Path(root).is_dir():
        log.info("knowledge folder %s not found; memory left empty", root)
        return None
    report = import_knowledge(session, Path(root))
    log.info("memory seeded from %s: %d documents", root, len(report["created"]))
    return report


# --------------------------------------------------------------------------------------------------------
# CRUD
# --------------------------------------------------------------------------------------------------------
def _company_name(doc: MemoryDocument) -> str | None:
    if not doc.company_id:
        return None
    session = object_session(doc)
    company = session.get(Company, doc.company_id) if session is not None else None
    return company.name if company is not None else None


def to_dict(doc: MemoryDocument) -> dict[str, Any]:
    meta = doc_meta(doc)
    return {
        "id": doc.id,
        "key": meta["key"],
        "kind": doc.kind,
        "company_id": doc.company_id,
        "company_name": _company_name(doc),
        "title": doc.title,
        "body_md": doc_body(doc),
        "version": doc.version,
        "is_active": doc.is_active,
        "source_url": doc.source_url,
        "verified_on": doc.verified_on,
        "priority": int(meta.get("priority") or 3),
        "tags": list(meta.get("tags") or []),
        "origin": meta.get("origin") or "user",
        "path": meta.get("path"),
        "created_at": doc.created_at,
        "updated_at": doc.updated_at,
        "created_by": doc.created_by,
        "updated_by": doc.updated_by,
    }


def get_doc(session: Session, doc_id: str) -> MemoryDocument:
    doc = session.get(MemoryDocument, doc_id)
    if doc is None:
        raise AppError("not_found", "مستند الذاكرة غير موجود", 404, {"id": doc_id})
    return doc


def versions_of(session: Session, doc: MemoryDocument) -> list[MemoryDocument]:
    return _versions(session, doc_meta(doc)["key"], doc.company_id) or [doc]


def list_docs(
    session: Session,
    *,
    kind: list[str] | None = None,
    company_id: str | None = None,
    q: str | None = None,
    include_inactive: bool = False,
) -> list[MemoryDocument]:
    stmt = select(MemoryDocument)
    if kind:
        stmt = stmt.where(MemoryDocument.kind.in_(kind))
    if company_id:
        stmt = stmt.where(MemoryDocument.company_id == company_id)
    rows = list(session.scalars(stmt))
    latest: dict[tuple[str | None, str], MemoryDocument] = {}
    for doc in rows:
        k = (doc.company_id, doc_meta(doc)["key"])
        if k not in latest or doc.version > latest[k].version:
            latest[k] = doc
    docs = [d for d in latest.values() if include_inactive or d.is_active]
    if q and q.strip():
        needle = normalize_arabic(q)
        docs = [d for d in docs if needle in normalize_arabic(d.title + "\n" + doc_body(d))]
    return sorted(docs, key=lambda d: (d.kind, d.company_id or "", doc_meta(d)["key"]))


def active_docs(
    session: Session, kinds: list[str] | None = None, company_id: str | None = None
) -> list[MemoryDocument]:
    stmt = select(MemoryDocument).where(MemoryDocument.is_active.is_(True))
    if kinds:
        stmt = stmt.where(MemoryDocument.kind.in_(kinds))
    stmt = (
        stmt.where(MemoryDocument.company_id == company_id)
        if company_id
        else stmt.where(MemoryDocument.company_id.is_(None))
    )
    return sorted(session.scalars(stmt), key=lambda d: doc_meta(d)["key"])


def _check_company(session: Session, kind: str, company_id: str | None) -> None:
    if kind == MemoryKind.company_note:
        if not company_id:
            raise AppError("company_required", "ملاحظة الشركة تحتاج إلى شركة", 422)
        if session.get(Company, company_id) is None:
            raise AppError("invalid_company", "الشركة غير موجودة", 422, {"company_id": company_id})
    elif company_id:
        raise AppError("company_not_allowed", "الشركة تُحدد لملاحظات الشركات فقط", 422)


def create_doc(session: Session, ctx: Ctx, data: dict[str, Any]) -> MemoryDocument:
    kind = str(data["kind"])
    company_id = data.get("company_id")
    _check_company(session, kind, company_id)
    doc_id = new_id()
    key = f"company/{company_id}/{doc_id}" if company_id else f"doc/{doc_id}"
    meta = {
        "key": key,
        "priority": int(data.get("priority") or (2 if company_id else 3)),
        "tags": clean_tags(data.get("tags")),
        "origin": "user",
    }
    doc = MemoryDocument(
        id=doc_id,
        kind=kind,
        company_id=company_id,
        title=str(data["title"]).strip()[:300],
        body_md=str(data["body_md"]).replace("\r\n", "\n"),
        meta_json=clean_meta(meta),
        version=1,
        is_active=True,
        source_url=data.get("source_url") or None,
        verified_on=data.get("verified_on"),
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(doc)
    session.flush()
    audit.record_ctx(
        session, ctx, "memory.create", "memory_document", doc.id, None, audit.snapshot(doc, MEMORY_FIELDS)
    )
    return doc


def update_doc(session: Session, ctx: Ctx, doc_id: str, changes: dict[str, Any]) -> MemoryDocument:
    """PATCH = a new version built from ``doc_id`` (editing an old version restores it as the newest)."""

    base = get_doc(session, doc_id)
    meta = doc_meta(base)
    versions = versions_of(session, base)
    newest = max(v.version for v in versions)
    if "tags" in changes and changes["tags"] is not None:
        meta["tags"] = clean_tags(changes["tags"])
    if changes.get("priority") is not None:
        meta["priority"] = int(changes["priority"])
    meta["origin"] = meta.get("origin") or "user"
    meta.pop("removed", None)
    if meta.get("origin") == "knowledge":
        meta["edited"] = True
    body = changes.get("body_md")
    body = doc_body(base) if body is None else str(body).replace("\r\n", "\n")
    for v in versions:
        v.is_active = False
    doc = MemoryDocument(
        kind=base.kind,
        company_id=base.company_id,
        title=(str(changes["title"]).strip()[:300] if changes.get("title") else base.title),
        body_md=body,
        meta_json=clean_meta(meta),
        version=newest + 1,
        is_active=True,
        source_url=(changes["source_url"] or None) if "source_url" in changes else base.source_url,
        verified_on=changes["verified_on"] if "verified_on" in changes else base.verified_on,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(doc)
    session.flush()
    audit.record_ctx(
        session,
        ctx,
        "memory.update",
        "memory_document",
        doc.id,
        {"id": base.id, "version": base.version},
        {"version": doc.version, **{k: audit.jsonable(v) for k, v in changes.items() if k != "body_md"}},
    )
    return doc


def deactivate_doc(session: Session, ctx: Ctx, doc_id: str) -> MemoryDocument:
    doc = get_doc(session, doc_id)
    versions = versions_of(session, doc)
    for v in versions:
        v.is_active = False
        v.updated_by = ctx.user_id
    session.flush()
    audit.record_ctx(
        session, ctx, "memory.delete", "memory_document", doc.id, {"is_active": True}, {"is_active": False}
    )
    return max(versions, key=lambda v: v.version)


def build_bundle(*args: Any, **kwargs: Any):  # noqa: ANN201 - re-export (see app.ai.bundler.build_bundle)
    from app.ai.bundler import build_bundle as _build

    return _build(*args, **kwargs)
