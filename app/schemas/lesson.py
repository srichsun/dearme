"""Request shape for the lessons book. The limits keep one save small."""
from typing import Literal

from pydantic import BaseModel, Field


class LessonItem(BaseModel):
    text: str = Field(max_length=2000)
    # None: a plain bullet. True/False: a checkbox, ticked or not.
    done: bool | None = None


class LessonPage(BaseModel):
    type: Literal["quote", "list"]
    text: str = Field(default="", max_length=5000)
    title: str = Field(default="", max_length=300)
    items: list[LessonItem] = Field(default_factory=list, max_length=200)


class LessonBookWrite(BaseModel):
    title: str = Field(default="", max_length=300)
    author: str = Field(default="", max_length=300)
    pages: list[LessonPage] = Field(max_length=1000)
