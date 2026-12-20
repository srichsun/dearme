"""The lessons book: read it, or replace it whole."""
from sqlalchemy import select

from app.core import db
from app.models import LessonBook


def get_book(user_id: str) -> dict | None:
    """None until the person has imported or written one."""
    with db.get_session() as s:
        row = s.scalar(select(LessonBook).where(LessonBook.user_id == user_id))
        return row.data if row else None


def save_book(user_id: str, data: dict) -> dict:
    with db.get_session() as s:
        row = s.scalar(select(LessonBook).where(LessonBook.user_id == user_id))
        if row is None:
            s.add(LessonBook(user_id=user_id, data=data))
        else:
            row.data = data
        s.commit()
    return data
