"""A meal, in words or a photo, to numbers — then checked against Taiwan's
food table.

The model's job is the part a person hates doing: break "炸雞胸加薯條" into
items and guess grams. The table's job is the part a model is bad at:
the numbers. Each item that matches a table food gets the official values
× grams (source "tfnd"); the rest keep the model's guess ("model"). A
nutrition-label photo is different: the model reads the printed numbers
and we trust them ("label").
"""
import base64
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

from langchain_core.messages import HumanMessage
from pydantic import BaseModel, Field

from app.services import brand_lookup, chat_model, food, food_items, nutrition_db
from app.models.food import SLOTS
from app.services.nutrition_db import NUTRIENTS


class _Item(BaseModel):
    name: str = Field(description="the item as the person would call it, in their language")
    grams: float = Field(description="estimated weight eaten, in grams")
    kcal: float
    protein: float = Field(description="grams of protein")
    carbs: float = Field(description="grams of carbohydrate")
    fat: float = Field(description="grams of fat")
    brand: str | None = Field(
        default=None,
        description=(
            "for a branded or packaged product, the brand and product as the person said it, "
            "e.g. 'ON Gold Standard Whey Isolate 香草', '麥當勞 無敵豬肉滿福堡加蛋', '7-11 御飯糰 鮪魚'; "
            "empty for plain foods"
        ),
    )
    url: str | None = None
    published: bool = Field(
        default=False,
        description=(
            "true only when the numbers come from the brand's own published nutrition table "
            "(McDonald's, 7-Eleven, Starbucks…), not from your estimate"
        ),
    )
    table_name: str | None = Field(
        default=None,
        description=(
            "the plain Traditional-Chinese generic food this item is made of, as a "
            "food-composition table would list it: 雞胸肉, 白飯, 馬鈴薯, 雞蛋, 鮭魚. "
            "Empty for dishes with no single main ingredient."
        ),
    )


class _Estimate(BaseModel):
    items: list[_Item] = Field(default_factory=list)
    slot: str | None = Field(
        default=None,
        description="breakfast, lunch, dinner or snack — only if the person says which meal this is; else empty",
    )
    note: str = Field(default="", description="one short line on what was assumed")
    is_label: bool = Field(
        default=False, description="true when the photo (or every photo) is a nutrition facts label (營養標示), not the food itself"
    )


MEAL_PROMPT = """You estimate what a person ate. Break it into items with grams and nutrition for the amount eaten. Taiwanese portions unless told otherwise (一碗白飯 ≈ 200 g, 一份雞胸 ≈ 150 g, 一杯手搖飲 ≈ 500 ml). If there is a photo, judge portions from it and use the words as hints. Several photos are one meal: count a food once even if it shows in more than one photo; a photo of a nutrition label gives that item's numbers as printed. Answer item names in the person's language. For a branded chain product (麥當勞, 7-Eleven, 全家, 星巴克, 摩斯…) use the brand's published Taiwan nutrition table if you know it and set published=true; otherwise estimate and leave it false. For table_name give the generic ingredient a food-composition table would list — for plain black coffee, tea or water give nothing, they are close to zero. If the photo is a nutrition facts label (營養標示) rather than the food, set is_label true, read the printed numbers exactly (per serving, servings per package) and return ONE item named after the product for the amount the person says they ate (the whole package if they don't say), table_name empty. Description: {text}"""

LABEL_PROMPT = """This is a nutrition facts label (營養標示). Read the numbers exactly: per-serving values and servings per package. The person ate {portion}. Return ONE item named after the product with kcal, protein, carbs, fat for what was eaten, grams = serving size × servings eaten if shown. table_name empty. Words from the person: {text}"""


@lru_cache(maxsize=2)
def _estimator(vision: bool):
    """The better model for photos (it has to see), the cheap one for words."""
    return chat_model.build_chat_model(
        timeout=chat_model.WRITE_TIMEOUT, worker=not vision
    ).with_structured_output(_Estimate)


def ask_model(text: str, photo: bytes | list[bytes] | None, content_type: str, kind: str) -> _Estimate:
    photos = _as_list(photo)
    prompt = (
        LABEL_PROMPT.format(text=text or "(none)", portion=text or "the whole package")
        if kind == "label"
        else MEAL_PROMPT.format(text=text or "(see photo)")
    )
    content: list = [{"type": "text", "text": prompt}]
    for data in photos:
        b64 = base64.b64encode(data).decode()
        content.append({"type": "image_url", "image_url": {"url": f"data:{content_type};base64,{b64}"}})
    return _estimator(vision=bool(photos)).invoke([HumanMessage(content=content)])


def _as_list(photo: bytes | list[bytes] | None) -> list[bytes]:
    """One photo or several, as a list."""
    if not photo:
        return []
    return [p for p in photo if p] if isinstance(photo, list) else [photo]


def _far_apart(a: float, b: float) -> bool:
    """Three times or more apart: 黑咖啡 (≈5 kcal) matched to 三合一咖啡
    (≈117) is a wrong match, not a correction."""
    if a <= 0 or b <= 0:
        return max(a, b) > 30
    return max(a, b) / min(a, b) >= 3


MAX_LOOKUPS = 3


def find_brands(estimate: _Estimate, user_id: str | None, saved: list[dict] | None = None) -> _Estimate:
    """For each named brand the person hasn't saved, fetch the maker's own
    numbers and put them on the item, scaled to the grams eaten. In
    parallel, one search per distinct brand: each lookup is a web search."""
    todo = [
        it for it in estimate.items
        if it.brand and not it.published and it.grams >= 0
        and not (user_id and (food_items.match(user_id, it.name, saved) or food_items.match(user_id, it.brand, saved)))
    ]
    brands = list(dict.fromkeys(it.brand for it in todo))[:MAX_LOOKUPS]
    if not brands:
        return estimate
    with ThreadPoolExecutor(max_workers=MAX_LOOKUPS) as pool:
        by_brand = dict(zip(brands, pool.map(brand_lookup.lookup, brands)))
    for it in todo:
        official = by_brand.get(it.brand)
        if not official:
            continue
        serving = official["serving_g"]
        factor = (it.grams / serving) if (serving and it.grams > 0) else 1.0
        for n in NUTRIENTS:
            setattr(it, n, official[n] * factor)
        if not it.grams and serving:
            it.grams = serving
        it.published, it.url = True, official["url"]
        if official["product"] and not it.name:
            it.name = official["product"]
    return estimate


def check(estimate: _Estimate, kind: str, user_id: str | None = None, saved: list[dict] | None = None) -> dict:
    """Decide each item's numbers and say where they came from.

    Order: a label photo is read as printed → the person's own saved food
    → the brand's published table (the model quoting it) → the Taiwan table
    (unless it disagrees wildly with the estimate) → the estimate."""
    items = []
    for it in estimate.items:
        row = {
            "name": it.name, "grams": round(it.grams, 0),
            "kcal": round(it.kcal, 0), "protein": round(it.protein, 1),
            "carbs": round(it.carbs, 1), "fat": round(it.fat, 1),
            "source": "label" if kind == "label" else ("brand" if it.published else "model"),
            "matched": None, "url": it.url,
        }
        mine = food_items.match(user_id, it.name, saved) if user_id and kind != "label" else None
        if mine and it.grams > 0:
            row.update(nutrition_db.per_grams(mine, it.grams))
            row["source"], row["matched"] = "saved", mine["name"]
        elif kind != "label" and not it.published:
            hit = nutrition_db.match(it.table_name or "") or nutrition_db.match(it.name)
            if hit and it.grams > 0:
                table = nutrition_db.per_grams(hit, it.grams)
                if _far_apart(table["kcal"], it.kcal):
                    row["matched"] = f"資料庫對到「{hit['name']}」但差太多，未採用"
                else:
                    row.update(table)
                    row["source"], row["matched"] = "tfnd", hit["name"]
        items.append(row)
    totals = food.totals(items)
    sources = {i["source"] for i in items}
    source = sources.pop() if len(sources) == 1 else ("mixed" if sources else "model")
    slot = estimate.slot if estimate.slot in SLOTS else food.slot_at()
    return {"items": items, "totals": totals, "note": estimate.note, "source": source, "slot": slot}


def estimate(text: str, photo: bytes | list[bytes] | None = None, content_type: str = "image/jpeg", kind: str = "meal",
             user_id: str | None = None) -> dict:
    est = ask_model(text, photo, content_type, kind)
    if est.is_label:  # one photo button: the model tells a label from a plate
        kind = "label"
    saved = food_items.list_items(user_id) if user_id else []  # one query, reused for every item
    if kind != "label":
        est = find_brands(est, user_id, saved)
    return {**check(est, kind, user_id, saved), "kind": kind}
