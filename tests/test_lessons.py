"""The lessons book: saved whole, read back, never across accounts."""
import pytest
from fastapi.testclient import TestClient

from app.core import security as auth
from app.main import app
from app.services import lessons

client = TestClient(app)
BOOK = {
    "title": "Notes",
    "author": "Me",
    "pages": [
        {"type": "quote", "text": "Keep it simple.", "title": "", "items": []},
        {"type": "list", "text": "", "title": "Morning", "items": [{"text": "Water", "done": False}]},
    ],
}


def test_no_book_until_one_is_saved(sqlite_db):
    assert lessons.get_book("u1") is None


def test_saving_replaces_the_whole_book(sqlite_db):
    lessons.save_book("u1", BOOK)
    lessons.save_book("u1", {**BOOK, "pages": BOOK["pages"][:1]})

    assert len(lessons.get_book("u1")["pages"]) == 1


def test_nothing_crosses_accounts(sqlite_db):
    lessons.save_book("u2", BOOK)

    assert lessons.get_book("u1") is None


@pytest.fixture
def signed_in(sqlite_db):
    app.dependency_overrides[auth.current_user_uid] = lambda: "u-lessons"
    yield
    app.dependency_overrides.pop(auth.current_user_uid, None)


def test_the_routes(signed_in):
    assert client.get("/api/lessons").json() == {"book": None}
    assert client.put("/api/lessons", json=BOOK).status_code == 200
    assert client.get("/api/lessons").json()["book"] == BOOK


def test_a_bad_page_is_refused(signed_in):
    bad = {**BOOK, "pages": [{"type": "video", "text": "x"}]}

    assert client.put("/api/lessons", json=bad).status_code == 422


def test_lessons_need_a_sign_in(sqlite_db):
    assert client.get("/api/lessons").status_code == 401
    assert client.put("/api/lessons", json=BOOK).status_code == 401
