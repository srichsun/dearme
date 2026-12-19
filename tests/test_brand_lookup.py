"""The web lookup's reply, parsed strictly; the estimator using it."""
from app.services import brand_lookup, food_estimate as fe, food_items


def test_parse_takes_only_a_found_object_with_numbers():
    ok = brand_lookup.parse('Sure: {"found": true, "product": "ON Whey", "serving_g": 30, "kcal": 100, "protein": 25, "carbs": 1, "fat": 0, "url": "https://x"}')
    assert ok == {"kcal": 100.0, "protein": 25.0, "carbs": 1.0, "fat": 0.0, "serving_g": 30.0, "product": "ON Whey", "url": "https://x"}
    assert brand_lookup.parse('{"found": false}') is None
    assert brand_lookup.parse("no json here") is None
    assert brand_lookup.parse('{"found": true, "kcal": "lots"}') is None
    assert brand_lookup.parse('{"found": true, "kcal": 100, "protein": 1, "carbs": 1, "fat": 1}')["serving_g"] is None


def _est(*items):
    return fe._Estimate(items=[fe._Item(**i) for i in items])


def test_a_named_brand_is_looked_up_scaled_and_marked(monkeypatch, sqlite_db):
    seen = []

    def fake(product):
        seen.append(product)
        return {"kcal": 100, "protein": 25, "carbs": 1, "fat": 0, "serving_g": 30, "product": "ON Whey", "url": "https://on"}

    monkeypatch.setattr(brand_lookup, "lookup", fake)
    est = _est({"name": "ON Whey 香草 一匙", "grams": 60, "kcal": 140, "protein": 24, "carbs": 3, "fat": 1.5, "brand": "ON Gold Standard Whey Isolate 香草"})
    out = fe.check(fe.find_brands(est, "u1"), "meal", "u1")
    item = out["items"][0]
    assert seen == ["ON Gold Standard Whey Isolate 香草"]
    assert item["source"] == "brand" and item["url"] == "https://on"
    assert item["kcal"] == 200 and item["protein"] == 50  # two scoops' worth


def test_no_lookup_for_plain_food_published_or_saved(monkeypatch, sqlite_db):
    seen = []
    monkeypatch.setattr(brand_lookup, "lookup", lambda p: seen.append(p))
    food_items.remember("u1", "Elite Whey 香草", 30, {"kcal": 140, "protein": 24, "carbs": 3, "fat": 1.5}, "brand")
    est = _est(
        {"name": "白飯", "grams": 200, "kcal": 300, "protein": 5, "carbs": 65, "fat": 0.5},
        {"name": "麥當勞薯條", "grams": 100, "kcal": 300, "protein": 4, "carbs": 40, "fat": 15, "brand": "麥當勞 薯條", "published": True},
        {"name": "Elite Whey 香草", "grams": 30, "kcal": 1, "protein": 1, "carbs": 1, "fat": 1, "brand": "Elite Whey 香草"},
    )
    out = fe.check(fe.find_brands(est, "u1"), "meal", "u1")
    assert seen == []
    assert [i["source"] for i in out["items"]] == ["tfnd", "brand", "saved"]


def test_a_failed_lookup_leaves_the_estimate(monkeypatch):
    monkeypatch.setattr(brand_lookup, "lookup", lambda p: None)
    est = _est({"name": "神秘牌蛋白粉", "grams": 30, "kcal": 120, "protein": 20, "carbs": 5, "fat": 2, "brand": "神秘牌 蛋白粉"})
    item = fe.check(fe.find_brands(est, None), "meal")["items"][0]
    assert item["source"] == "model" and item["kcal"] == 120 and item["url"] is None


def test_one_search_per_brand_even_when_two_items_share_it(monkeypatch):
    seen = []

    def fake(product):
        seen.append(product)
        return {"kcal": 100, "protein": 10, "carbs": 10, "fat": 1, "serving_g": 100, "product": "", "url": None}

    monkeypatch.setattr(brand_lookup, "lookup", fake)
    est = _est(
        {"name": "御飯糰", "grams": 100, "kcal": 1, "protein": 1, "carbs": 1, "fat": 1, "brand": "7-11 御飯糰"},
        {"name": "御飯糰 第二個", "grams": 200, "kcal": 1, "protein": 1, "carbs": 1, "fat": 1, "brand": "7-11 御飯糰"},
    )
    out = fe.check(fe.find_brands(est, None), "meal")
    assert seen == ["7-11 御飯糰"]
    assert [i["kcal"] for i in out["items"]] == [100, 200]
