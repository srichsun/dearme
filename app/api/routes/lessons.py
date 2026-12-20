"""The lessons book, scoped to the signed-in person."""
from fastapi import APIRouter

from app.api.deps import CurrentUid
from app.schemas.lesson import LessonBookWrite
from app.services import lessons

router = APIRouter(prefix="/api/lessons", tags=["lessons"])


@router.get("")
def get_book(uid: CurrentUid):
    return {"book": lessons.get_book(uid)}


@router.put("")
def save_book(req: LessonBookWrite, uid: CurrentUid):
    return {"book": lessons.save_book(uid, req.model_dump())}
