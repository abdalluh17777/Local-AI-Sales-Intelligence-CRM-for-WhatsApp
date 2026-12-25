"""Notes on companies, contacts and deals (Markdown body, pinned first)."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import Ctx, PageParams
from app.core.ws import hub
from app.models.identity import User
from app.models.timeline import Note
from app.schemas.timeline import NoteCreateIn, NoteOut, NotePatchIn
from app.services import attachments, audit
from app.services.common import get_or_404, paginate

NOTE_FIELDS = ("entity_type", "entity_id", "body_md", "is_pinned")


def notes_out(session: Session, rows: list[Note]) -> list[NoteOut]:
    ids = {n.created_by for n in rows if n.created_by}
    names = dict(session.execute(select(User.id, User.name).where(User.id.in_(ids))).all()) if ids else {}
    out = []
    for n in rows:
        item = NoteOut.model_validate(n)
        item.author_name = names.get(n.created_by) if n.created_by else None
        out.append(item)
    return out


def list_notes(
    session: Session, paging: PageParams, entity_type: str | None, entity_id: str | None, pinned: bool | None
) -> tuple[list[NoteOut], int]:
    stmt = select(Note)
    if entity_type:
        stmt = stmt.where(Note.entity_type == entity_type)
    if entity_id:
        stmt = stmt.where(Note.entity_id == entity_id)
    if pinned is not None:
        stmt = stmt.where(Note.is_pinned.is_(pinned))
    stmt = stmt.order_by(Note.is_pinned.desc(), Note.created_at.desc(), Note.id.desc())
    rows, total = paginate(session, stmt, paging.page, paging.page_size)
    return notes_out(session, rows), total


def _publish(session: Session, event: str, note: Note) -> None:
    hub.publish_after_commit(
        session, event, {"id": note.id, "entity_type": note.entity_type, "entity_id": note.entity_id}
    )


def create_note(session: Session, ctx: Ctx, data: NoteCreateIn) -> Note:
    entity_type = str(data.entity_type)
    attachments.check_entity(session, entity_type, data.entity_id)
    note = Note(
        entity_type=entity_type,
        entity_id=data.entity_id,
        body_md=data.body_md,
        is_pinned=data.is_pinned,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    session.add(note)
    session.flush()
    audit.record_ctx(session, ctx, "note.create", "note", note.id, None, audit.snapshot(note, NOTE_FIELDS))
    _publish(session, "note.created", note)
    return note


def update_note(session: Session, ctx: Ctx, note_id: str, data: NotePatchIn) -> Note:
    note = get_or_404(session, Note, note_id, "الملاحظة")
    before = audit.snapshot(note, NOTE_FIELDS)
    changes = data.model_dump(exclude_unset=True)
    if changes.get("body_md") is not None:
        note.body_md = changes["body_md"]
    if changes.get("is_pinned") is not None:
        note.is_pinned = changes["is_pinned"]
    note.updated_by = ctx.user_id
    session.flush()
    audit.record_change(
        session, ctx, "note.update", "note", note.id, before, audit.snapshot(note, NOTE_FIELDS)
    )
    _publish(session, "note.updated", note)
    return note


def delete_note(session: Session, ctx: Ctx, note_id: str) -> None:
    note = get_or_404(session, Note, note_id, "الملاحظة")
    audit.record_ctx(session, ctx, "note.delete", "note", note.id, audit.snapshot(note, NOTE_FIELDS), None)
    session.delete(note)
    _publish(session, "note.deleted", note)
