"""Notes on companies, contacts and deals (pinned first)."""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import Response

from app.core.deps import DB, CurrentUser, Paging, RequestCtx
from app.models.enums import EntityType
from app.models.timeline import Note
from app.schemas.common import ERROR_RESPONSES, Page
from app.schemas.timeline import NoteCreateIn, NoteOut, NotePatchIn
from app.services import notes
from app.services.common import get_or_404

router = APIRouter(prefix="/notes", tags=["timeline"], responses=ERROR_RESPONSES)


@router.get("", response_model=Page[NoteOut])
def list_notes(
    db: DB,
    user: CurrentUser,
    paging: Paging,
    entity_type: EntityType | None = None,
    entity_id: str | None = None,
    pinned: bool | None = None,
) -> Page[NoteOut]:
    items, total = notes.list_notes(db, paging, str(entity_type) if entity_type else None, entity_id, pinned)
    return Page[NoteOut](items=items, total=total, page=paging.page, page_size=paging.page_size)


@router.post("", response_model=NoteOut, status_code=201)
def create_note(body: NoteCreateIn, db: DB, ctx: RequestCtx) -> NoteOut:
    note = notes.create_note(db, ctx, body)
    db.commit()
    return notes.notes_out(db, [note])[0]


@router.get("/{note_id}", response_model=NoteOut)
def get_note(note_id: str, db: DB, user: CurrentUser) -> NoteOut:
    return notes.notes_out(db, [get_or_404(db, Note, note_id, "الملاحظة")])[0]


@router.patch("/{note_id}", response_model=NoteOut)
def update_note(note_id: str, body: NotePatchIn, db: DB, ctx: RequestCtx) -> NoteOut:
    note = notes.update_note(db, ctx, note_id, body)
    db.commit()
    return notes.notes_out(db, [note])[0]


@router.delete("/{note_id}", status_code=204, response_class=Response)
def delete_note(note_id: str, db: DB, ctx: RequestCtx) -> Response:
    notes.delete_note(db, ctx, note_id)
    db.commit()
    return Response(status_code=204)
