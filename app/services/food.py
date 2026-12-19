"""The food log: what was eaten each day, the day's targets, the report."""
import json
from datetime import date, datetime, timedelta

from sqlalchemy import select

from app.core import clock, db
from app.models import FoodLog, NutritionTarget
from app.models.food import KINDS, SLOTS, SOURCES
from app.services import food_items
from app.services.nutrition_db import NUTRIENTS, rounded
DEFAULT_TARGET = {"kcal": 2500, "protein": 160, "carbs": 280, "fat": 80}


class FoodError(ValueError):
    pass


DAY_STARTS_AT = 4  # a midnight snack still belongs to the day it ends


def today(when: datetime | None = None) -> date:
    """The food day: Taiwan time, but it turns over at 4 a.m., not midnight."""
    return ((when or datetime.now(clock.TZ)).astimezone(clock.TZ) - timedelta(hours=DAY_STARTS_AT)).date()


def slot_at(when: datetime | None = None) -> str:
    """The meal a time of day suggests, in Taiwan time."""
    hour = (when or datetime.now(clock.TZ)).astimezone(clock.TZ).hour
    if 4 <= hour < 11:
        return "breakfast"
    if 11 <= hour < 15:
        return "lunch"
    if 17 <= hour < 22:
        return "dinner"
    return "snack"


def _dict(log: FoodLog) -> dict:
    return {
        "id": log.id,
        "day": log.day.isoformat(),
        "eaten_at": log.eaten_at.isoformat(),
        "text": log.text,
        "photo_url": log.photo_url,
        "kind": log.kind,
        "slot": log.slot or slot_at(log.eaten_at),
        "kcal": log.kcal, "protein": log.protein, "carbs": log.carbs, "fat": log.fat,
        "items": json.loads(log.items or "[]"),
        "source": log.source,
        "meal_id": log.meal_id,
    }


def _numbers(values: dict) -> dict:
    out = {}
    for n in NUTRIENTS:
        v = values.get(n)
        if v is None or isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0 or v > 20000:
            raise FoodError(f"{n} must be a number from 0 up")
        out[n] = float(v)
    return out


def add_log(user_id: str, *, text: str, kcal, protein, carbs, fat, kind="meal", items=None,
            source="model", photo_url=None, meal_id=None, day: date | None = None, slot: str | None = None) -> dict:
    text = (text or "").strip()
    if not text:
        raise FoodError("Say what was eaten")
    if kind not in KINDS:
        raise FoodError(f"Unknown kind {kind!r}")
    if source not in SOURCES:
        raise FoodError(f"Unknown source {source!r}")
    if slot is not None and slot not in SLOTS:
        raise FoodError(f"Unknown slot {slot!r}")
    numbers = _numbers({"kcal": kcal, "protein": protein, "carbs": carbs, "fat": fat})
    with db.get_session() as s:
        log = FoodLog(
            user_id=user_id, day=day or today(), text=text, kind=kind, source=source, slot=slot or slot_at(),
            items=json.dumps(items or [], ensure_ascii=False), photo_url=photo_url, meal_id=meal_id,
            **numbers,
        )
        s.add(log)
        s.commit()
        out = _dict(log)
    # Real numbers are worth keeping: a label read or a brand's table.
    for it in items or []:
        if isinstance(it, dict) and it.get("source") in ("label", "brand"):
            food_items.remember(user_id, it.get("name", ""), it.get("grams") or 0, it, it["source"])
    return out


def _own(s, user_id: str, log_id: int) -> FoodLog | None:
    return s.scalar(select(FoodLog).where(FoodLog.id == log_id, FoodLog.user_id == user_id))


def update_log(user_id: str, log_id: int, **changes) -> dict | None:
    with db.get_session() as s:
        log = _own(s, user_id, log_id)
        if log is None:
            return None
        if "text" in changes and changes["text"] is not None:
            text = changes["text"].strip()
            if not text:
                raise FoodError("Say what was eaten")
            log.text = text
        nums = {n: changes[n] for n in NUTRIENTS if changes.get(n) is not None}
        if nums:
            current = {n: getattr(log, n) for n in NUTRIENTS}
            for n, v in _numbers({**current, **nums}).items():
                setattr(log, n, v)
            if log.source == "label":  # edited by hand: no longer the label's word
                log.source = "model"
        s.commit()
        return _dict(log)


def drop_item(user_id: str, log_id: int, index: int) -> dict | None:
    """Take one item out of an entry; its numbers become the rest's sum.
    The entry goes when its last item does. None if there is no such item."""
    with db.get_session() as s:
        log = _own(s, user_id, log_id)
        items = json.loads(log.items or "[]") if log else []
        if not 0 <= index < len(items):
            return None
        items.pop(index)
        if not items:
            s.delete(log)
            s.commit()
            return {"deleted": log_id}
        log.items = json.dumps(items, ensure_ascii=False)
        for n, v in totals(items).items():
            setattr(log, n, v)
        s.commit()
        return _dict(log)


def _whole_entry_moves(user_id: str, changes: list[dict]) -> list[dict]:
    """Every food of one entry moved to the same meal = the entry moves,
    in one piece, instead of splitting into one entry per food."""
    moves: dict[int, list[dict]] = {}
    for c in changes:
        if c.get("action") == "move" and c.get("index") is not None:
            moves.setdefault(c.get("log_id"), []).append(c)
    with db.get_session() as s:
        whole = {}
        for log_id, group in moves.items():
            log = _own(s, user_id, log_id)
            count = len(json.loads(log.items or "[]")) if log else 0
            if count and {c["index"] for c in group} == set(range(count)) and len({c.get("slot") for c in group}) == 1:
                whole[log_id] = group[0].get("slot")
    rest = [c for c in changes if not (c.get("action") == "move" and c.get("log_id") in whole and c.get("index") is not None)]
    return rest + [{"log_id": log_id, "index": None, "action": "move", "slot": slot} for log_id, slot in whole.items()]


def apply_changes(user_id: str, changes: list[dict]) -> int:
    """Edit what's already logged: move a food to another meal, change its
    grams (its numbers scale with them), or remove it. Each change names a
    food by entry id and position (`index` None = the whole entry). Grams
    go first, then the rest from the last position back, so earlier
    positions stay valid. Returns how many changes took."""
    changes = _whole_entry_moves(user_id, changes)
    done = 0
    order = sorted(changes, key=lambda c: (c.get("action") != "grams", -(c.get("index") if c.get("index") is not None else -1)))
    with db.get_session() as s:
        for c in order:
            log = _own(s, user_id, c.get("log_id"))
            if log is None:
                continue
            items = json.loads(log.items or "[]")
            i = c.get("index")
            if i is not None and not 0 <= i < len(items):
                continue
            action = c.get("action")
            if action == "grams" and i is not None and (c.get("grams") or 0) > 0 and items[i].get("grams"):
                factor = c["grams"] / items[i]["grams"]
                scaled = rounded({n: float(items[i].get(n) or 0) * factor for n in NUTRIENTS})
                items[i] = {**items[i], **scaled, "grams": round(c["grams"]), "source": "model"}
            elif action == "move" and c.get("slot") in SLOTS:
                if i is None or len(items) <= 1:
                    log.slot = c["slot"]
                else:
                    item = items.pop(i)
                    s.add(FoodLog(
                        user_id=user_id, day=log.day, eaten_at=log.eaten_at, text=item.get("name") or log.text,
                        kind=log.kind, source=item.get("source") if item.get("source") in SOURCES else "model",
                        slot=c["slot"], items=json.dumps([item], ensure_ascii=False),
                        **_numbers(rounded({n: float(item.get(n) or 0) for n in NUTRIENTS})),
                    ))
            elif action == "remove":
                if i is None or len(items) <= 1:
                    s.delete(log)
                    done += 1
                    continue
                items.pop(i)
            else:
                continue
            log.items = json.dumps(items, ensure_ascii=False)
            if items:
                for n, v in totals(items).items():
                    setattr(log, n, v)
            done += 1
        s.commit()
    return done


def delete_log(user_id: str, log_id: int) -> bool:
    with db.get_session() as s:
        log = _own(s, user_id, log_id)
        if log is None:
            return False
        s.delete(log)
        s.commit()
        return True


def totals(logs: list[dict]) -> dict:
    return rounded({n: sum(float(x.get(n) or 0) for x in logs) for n in NUTRIENTS})


def day_logs(user_id: str, day: date) -> list[dict]:
    if not user_id:
        return []
    with db.get_session() as s:
        rows = s.scalars(
            select(FoodLog).where(FoodLog.user_id == user_id, FoodLog.day == day).order_by(FoodLog.eaten_at, FoodLog.id)
        )
        return [_dict(r) for r in rows]


def get_targets(user_id: str) -> dict:
    with db.get_session() as s:
        t = s.scalar(select(NutritionTarget).where(NutritionTarget.user_id == user_id))
        return {n: getattr(t, n) for n in NUTRIENTS} if t else dict(DEFAULT_TARGET)


def set_targets(user_id: str, values: dict) -> dict:
    nums = {}
    for n in NUTRIENTS:
        v = values.get(n)
        if isinstance(v, bool) or not isinstance(v, int) or not 0 < v <= 20000:
            raise FoodError(f"{n} target must be a whole number above 0")
        nums[n] = v
    with db.get_session() as s:
        t = s.scalar(select(NutritionTarget).where(NutritionTarget.user_id == user_id))
        if t is None:
            s.add(NutritionTarget(user_id=user_id, **nums))
        else:
            for n, v in nums.items():
                setattr(t, n, v)
        s.commit()
    return nums


def report(user_id: str, days: int) -> dict:
    """The last `days` days ending today: each day's totals (zeros for a
    day with nothing logged), the average over logged days, and how many
    days landed within ±10% of the kcal target."""
    days = max(1, min(days, 90))
    end = today()
    start = end - timedelta(days=days - 1)
    with db.get_session() as s:
        rows = s.scalars(
            select(FoodLog).where(FoodLog.user_id == user_id, FoodLog.day >= start, FoodLog.day <= end)
        )
        by_day: dict[date, list[dict]] = {}
        for r in rows:
            by_day.setdefault(r.day, []).append(_dict(r))
    target = get_targets(user_id)
    series = []
    for i in range(days):
        d = start + timedelta(days=i)
        t = totals(by_day.get(d, []))
        series.append({"day": d.isoformat(), **t, "logged": d in by_day})
    logged = [x for x in series if x["logged"]]
    average = rounded({n: sum(x[n] for x in logged) / len(logged) for n in NUTRIENTS}) if logged else None
    on_target = sum(1 for x in logged if abs(x["kcal"] - target["kcal"]) <= 0.1 * target["kcal"])
    return {"days": series, "average": average, "logged_days": len(logged), "on_target_days": on_target, "targets": target}
