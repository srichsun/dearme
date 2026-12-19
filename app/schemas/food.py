"""Request shapes for the food log."""
from typing import Literal

from pydantic import BaseModel, StrictInt


class LogWrite(BaseModel):
    text: str
    kcal: float
    protein: float
    carbs: float
    fat: float
    kind: str = "meal"
    source: str = "model"
    items: list[dict] = []
    photo_url: str | None = None
    meal_id: int | None = None
    slot: str | None = None


class LogPatch(BaseModel):
    text: str | None = None
    kcal: float | None = None
    protein: float | None = None
    carbs: float | None = None
    fat: float | None = None


class Change(BaseModel):
    log_id: int
    index: int | None = None
    action: Literal["move", "grams", "remove"]
    slot: str | None = None
    grams: float | None = None


class EditsWrite(BaseModel):
    changes: list[Change]


class TargetsWrite(BaseModel):
    kcal: StrictInt
    protein: StrictInt
    carbs: StrictInt
    fat: StrictInt
