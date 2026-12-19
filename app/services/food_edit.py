"""Corrections said in words: "that was breakfast", "the banana was 100 g",
"take the Monster off".

The model sees today's foods, each with a reference, and answers either
"this is new food" (the caller counts it as usual) or a list of changes to
the foods already there. Nothing is changed here: the person sees the list
and confirms it, then food.apply_changes does the work.
"""
from functools import lru_cache
from typing import Literal

from langchain_core.messages import HumanMessage
from pydantic import BaseModel, Field

from app.core import clock
from app.services import chat_model, food


class _Change(BaseModel):
    ref: str = Field(description="the reference in brackets of the food to change, exactly as given, e.g. 12:0")
    action: Literal["move", "grams", "remove"]
    slot: Literal["breakfast", "lunch", "dinner", "snack"] | None = Field(default=None, description="for move")
    grams: float | None = Field(default=None, description="for grams: the new weight")


class _Plan(BaseModel):
    is_correction: bool = Field(
        description="true only if the person is fixing foods already logged today; false if they describe food they ate"
    )
    changes: list[_Change] = Field(default_factory=list)


PROMPT = """Foods logged today, each with a reference in brackets:
{foods}

The person just said: {text}

If they are correcting the foods above — saying a food or a whole meal belongs to another meal (breakfast, lunch, dinner, snack), that a food weighed a different amount, or that a food should be removed — set is_correction true and list one change per food affected, using the references above. "Those were breakfast" moves every food they mean. If they are describing food they ate, set is_correction false and no changes."""


@lru_cache(maxsize=1)
def _planner():
    return chat_model.build_chat_model(timeout=chat_model.WRITE_TIMEOUT, worker=True).with_structured_output(_Plan)


def _foods(logs: list[dict]) -> list[dict]:
    out = []
    for log in logs:
        items = log["items"] or [{"name": log["text"], "grams": None}]
        for index, it in enumerate(items):
            out.append({
                "ref": f"{log['id']}:{index}" if log["items"] else f"{log['id']}",
                "log_id": log["id"], "index": index if log["items"] else None,
                "name": it.get("name") or log["text"], "grams": it.get("grams"), "slot": log["slot"],
            })
    return out


def plan(user_id: str, text: str) -> list[dict] | None:
    """The changes this sentence asks for, described for the screen; None
    when it is new food (or nothing is logged today to correct)."""
    foods = _foods(food.day_logs(user_id, clock.today()))
    if not foods or not (text or "").strip():
        return None
    lines = "\n".join(f"[{f['ref']}] {f['name']}" + (f" {f['grams']:g} g" if f["grams"] else "") + f" ({f['slot']})" for f in foods)
    answer = _planner().invoke([HumanMessage(content=PROMPT.format(foods=lines, text=text))])
    return describe(answer, foods)


def describe(answer: _Plan, foods: list[dict]) -> list[dict] | None:
    """The model's answer as changes the screen can show and the API can
    apply; references it made up are dropped."""
    if not answer.is_correction:
        return None
    by_ref = {f["ref"]: f for f in foods}
    out = []
    for c in answer.changes:
        f = by_ref.get(c.ref.strip("[] "))
        if f is None or (c.action == "move" and not c.slot) or (c.action == "grams" and not (c.grams or 0) > 0):
            continue
        out.append({
            "log_id": f["log_id"], "index": f["index"], "action": c.action, "name": f["name"],
            "slot": c.slot, "from_slot": f["slot"], "grams": c.grams, "from_grams": f["grams"],
        })
    return out or None
