"""A branded product's official nutrition, found on the web.

"ON Gold Standard Whey Isolate 香草" → the maker's own label: per-serving
numbers, the serving size, and the page it came from. One model call with
web search switched on; it answers in strict JSON. Slow (10–20 s) and about
NT$1 a time, so it runs only for a named brand the person hasn't saved yet,
and never twice for the same name in one process.
"""
import json
import re
from functools import lru_cache

from langchain_openai import ChatOpenAI

from app.core import budget, config
from app.services.nutrition_db import NUTRIENTS

PROMPT = (
    "Find the OFFICIAL nutrition facts (from the maker's or chain's own site or label) for: {product}. "
    "Prefer the Taiwan listing if the brand sells there. Reply with ONLY a JSON object, no prose: "
    '{{"found": true|false, "product": "official product name", "serving_g": grams per serving as a number, '
    '"kcal": per serving, "protein": g, "carbs": g, "fat": g, "url": "the page"}}. '
    "If you cannot find the maker's own numbers, answer {{\"found\": false}}."
)

@lru_cache(maxsize=1)
def _model():
    return ChatOpenAI(
        model=budget.CHAT_MODEL, api_key=config.OPENAI_API_KEY, use_responses_api=True, timeout=45.0
    ).bind_tools([{"type": "web_search_preview"}])


def parse(text: str) -> dict | None:
    """The JSON object out of the reply, or None if it isn't a usable one."""
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        return None
    try:
        data = json.loads(m.group(0))
    except json.JSONDecodeError:
        return None
    if not data.get("found"):
        return None
    try:
        out = {f: float(data[f]) for f in NUTRIENTS}
        out["serving_g"] = float(data.get("serving_g") or 0) or None
    except (KeyError, TypeError, ValueError):
        return None
    if out["kcal"] < 0 or out["kcal"] > 5000:
        return None
    out["product"] = str(data.get("product") or "").strip()
    out["url"] = str(data.get("url") or "").strip() or None
    return out


@lru_cache(maxsize=256)
def lookup(product: str) -> dict | None:
    product = (product or "").strip()
    if not product or not config.OPENAI_API_KEY:
        return None
    try:
        reply = _model().invoke(PROMPT.format(product=product))
    except Exception:  # noqa: BLE001 — a failed search means "estimate instead", never an error
        return None
    return parse(reply.text if isinstance(reply.text, str) else str(reply.content))
