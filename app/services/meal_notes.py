"""The notes this person keeps about how they eat.

Add, list, delete — no edit, and no LLM. A note is kept exactly as said,
because it is raw material for a later "condense into patterns" step, and a
pattern drawn from paraphrased notes is a pattern about the paraphrase.
Said wrong? Delete it and say it again.

Every query filters on user_id as well as id, like the meals.
"""
from sqlalchemy import select

from app.core import db
from app.models import NOTE_KINDS, MealNote


class NoteError(ValueError):
    pass


def list_notes(user_id: str, kind: str | None = None) -> list[MealNote]:
    """One person's notes, newest first; one book, or all of them."""
    if not user_id:
        return []
    with db.get_session() as s:
        stmt = select(MealNote).where(MealNote.user_id == user_id)
        if kind:
            stmt = stmt.where(MealNote.kind == kind)
        stmt = stmt.order_by(MealNote.created_at.desc(), MealNote.id.desc())
        return list(s.scalars(stmt))


def add_note(user_id: str, text: str, kind: str = "reflect") -> MealNote | None:
    """Keep a note in one of the books. Blank input is ignored rather than
    stored; an unknown book is an error."""
    text = (text or "").strip()
    if not text:
        return None
    if kind not in NOTE_KINDS:
        raise NoteError(f"Unknown kind {kind!r}")
    with db.get_session() as s:
        note = MealNote(user_id=user_id, text=text, kind=kind)
        s.add(note)
        s.commit()
        return note


def delete_note(user_id: str, note_id: int) -> bool:
    """Remove one of this person's notes. False if it isn't theirs."""
    with db.get_session() as s:
        note = s.scalar(
            select(MealNote).where(MealNote.id == note_id, MealNote.user_id == user_id)
        )
        if note is None:
            return False
        s.delete(note)
        s.commit()
        return True
