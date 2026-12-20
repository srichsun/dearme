"""The food log: a day's entries and totals, targets, the report; the routes."""
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from app.core import clock
from app.core import security as auth
from app.main import app
from app.services import blobs, food, food_edit, food_estimate
from app.services.food import FoodError

client = TestClient(app)
UID = "u-food"
RICE = dict(text="一碗白飯", kcal=280, protein=5, carbs=62, fat=0.5)


def test_add_list_totals_and_edit(sqlite_db):
    a = food.add_log("u1", **RICE, source="tfnd", items=[{"name": "白飯"}])
    b = food.add_log("u1", text="雞胸", kcal=250, protein=45, carbs=0, fat=5)

    logs = food.day_logs("u1", food.today())
    assert [x["text"] for x in logs] == ["一碗白飯", "雞胸"]
    assert food.totals(logs) == {"kcal": 530, "protein": 50, "carbs": 62, "fat": 5.5}
    assert a["items"] == [{"name": "白飯"}]

    edited = food.update_log("u1", b["id"], kcal=300, text=" 雞胸 200g ")
    assert edited["kcal"] == 300 and edited["text"] == "雞胸 200g" and edited["protein"] == 45
    assert food.delete_log("u1", a["id"]) is True
    assert len(food.day_logs("u1", food.today())) == 1


def test_bad_input_is_refused(sqlite_db):
    with pytest.raises(FoodError):
        food.add_log("u1", **{**RICE, "text": " "})
    with pytest.raises(FoodError):
        food.add_log("u1", **{**RICE, "kcal": -1})
    with pytest.raises(FoodError):
        food.add_log("u1", **RICE, kind="snack")
    with pytest.raises(FoodError):
        food.add_log("u1", **RICE, source="guess")
    assert food.day_logs("u1", food.today()) == []


def test_editing_a_label_entry_by_hand_drops_the_label_claim(sqlite_db):
    a = food.add_log("u1", **RICE, kind="label", source="label")
    assert food.update_log("u1", a["id"], kcal=300)["source"] == "model"


def test_saving_a_log_remembers_label_and_brand_items(sqlite_db):
    from app.services import food_items

    food.add_log("u1", text="早餐", kcal=690, protein=28, carbs=52, fat=31, source="mixed", items=[
        {"name": "無敵豬肉滿福堡加蛋", "grams": 190, "kcal": 550, "protein": 25, "carbs": 47, "fat": 30, "source": "brand"},
        {"name": "無糖豆漿", "grams": 400, "kcal": 140, "protein": 14, "carbs": 6, "fat": 7, "source": "label"},
        {"name": "黑咖啡", "grams": 300, "kcal": 5, "protein": 0, "carbs": 0, "fat": 0, "source": "model"},
    ])
    saved = food_items.list_items("u1")
    assert [i["name"] for i in saved] == ["無敵豬肉滿福堡加蛋", "無糖豆漿"]
    burger = next(i for i in saved if i["name"].startswith("無敵"))
    assert burger["serving_g"] == 190 and round(burger["kcal"] * 1.9) == 550
    assert food_items.match("u1", "早上一個無敵豬肉滿福堡加蛋")["name"] == "無敵豬肉滿福堡加蛋"
    assert food_items.per_grams(burger, 190)["kcal"] == 550.0
    assert food_items.forget("u1", burger["id"]) is True
    assert food_items.forget("u2", saved[1]["id"]) is False


def test_targets_default_then_set(sqlite_db):
    assert food.get_targets("u1") == food.DEFAULT_TARGET
    assert food.set_targets("u1", {"kcal": 2200, "protein": 170, "carbs": 220, "fat": 70})["kcal"] == 2200
    assert food.get_targets("u1")["protein"] == 170
    for bad in ({"kcal": 0, "protein": 1, "carbs": 1, "fat": 1}, {"kcal": 2000.5, "protein": 1, "carbs": 1, "fat": 1}):
        with pytest.raises(FoodError):
            food.set_targets("u1", bad)


def test_the_report_has_every_day_and_averages_only_logged_ones(sqlite_db):
    yesterday = food.today() - timedelta(days=1)
    food.add_log("u1", **RICE, day=yesterday)
    food.add_log("u1", **RICE, day=yesterday)
    food.add_log("u1", text="x", kcal=2500, protein=1, carbs=1, fat=1)

    r = food.report("u1", 7)
    assert len(r["days"]) == 7 and r["days"][-1]["day"] == food.today().isoformat()
    assert r["days"][-1]["kcal"] == 2500 and r["days"][-2]["kcal"] == 560
    assert r["days"][0]["logged"] is False and r["days"][0]["kcal"] == 0
    assert r["logged_days"] == 2 and r["average"]["kcal"] == 1530
    assert r["on_target_days"] == 1  # 2500 vs the 2500 default


def test_nothing_crosses_accounts(sqlite_db):
    theirs = food.add_log("u2", **RICE)
    assert food.update_log("u1", theirs["id"], kcal=1) is None
    assert food.delete_log("u1", theirs["id"]) is False
    assert food.day_logs("u1", food.today()) == []
    assert food.report("u1", 3)["logged_days"] == 0


# --- routes ---

class _Planner:
    def __init__(self, answer):
        self.answer = answer

    def invoke(self, msgs):
        return self.answer

@pytest.fixture
def signed_in(sqlite_db, monkeypatch):
    app.dependency_overrides[auth.current_user_uid] = lambda: UID

    class Fake:
        def invoke(self, msgs):
            return food_estimate._Estimate(
                items=[food_estimate._Item(name="水煮馬鈴薯", grams=200, kcal=160, protein=4, carbs=36, fat=0.4, table_name="馬鈴薯")],
                note="估的",
            )

    monkeypatch.setattr(food_estimate, "_estimator", lambda vision: Fake())
    monkeypatch.setattr(food_estimate.brand_lookup, "lookup", lambda p: None)
    # No real model call for "is this a correction?": new food unless a test says so.
    monkeypatch.setattr(food_edit, "_planner", lambda: _Planner(food_edit._Plan(is_correction=False)))
    monkeypatch.setattr(blobs, "upload", lambda prefix, data, ct, ext=".jpg": ("food/x.jpg", "https://bucket/food/x.jpg"))
    yield
    app.dependency_overrides.pop(auth.current_user_uid, None)


def test_estimate_then_save_then_see_the_day(signed_in):
    est = client.post("/api/food/estimate", data={"text": "水煮馬鈴薯 200g", "kind": "meal"})
    assert est.status_code == 200
    body = est.json()
    assert body["totals"]["kcal"] == 148 and body["items"][0]["source"] == "tfnd"
    assert body["photo_url"] is None

    with_photo = client.post(
        "/api/food/estimate",
        data={"text": "", "kind": "meal"},
        files={"photo": ("p.jpg", b"\xff\xd8\xff", "image/jpeg")},
    )
    assert with_photo.json()["photo_url"] == "https://bucket/food/x.jpg"

    several = client.post(
        "/api/food/estimate",
        data={"text": "", "kind": "meal"},
        files=[("photos", ("a.jpg", b"\xff\xd8\xff", "image/jpeg")), ("photos", ("b.jpg", b"\xff\xd8\xff", "image/jpeg"))],
    )
    assert several.status_code == 200 and several.json()["photo_url"] == "https://bucket/food/x.jpg"
    too_many = client.post(
        "/api/food/estimate",
        data={"text": "", "kind": "meal"},
        files=[("photos", (f"{n}.jpg", b"\xff\xd8\xff", "image/jpeg")) for n in range(7)],
    )
    assert too_many.status_code == 422

    saved = client.post("/api/food", json={
        "text": "水煮馬鈴薯 200g", **body["totals"], "items": body["items"], "source": body["source"],
    })
    assert saved.status_code == 201
    day = client.get("/api/food").json()
    assert day["totals"]["kcal"] == 148 and day["targets"]["kcal"] == 2500
    assert client.patch(f"/api/food/{saved.json()['id']}", json={"kcal": 160}).json()["kcal"] == 160
    assert client.get("/api/food/report", params={"days": 3}).json()["logged_days"] == 1
    assert client.delete(f"/api/food/{saved.json()['id']}").json()["deleted"] == saved.json()["id"]


def test_estimate_refuses_nothing_and_bad_kinds(signed_in):
    assert client.post("/api/food/estimate", data={"text": "  ", "kind": "meal"}).status_code == 422
    assert client.post("/api/food/estimate", data={"text": "x", "kind": "snack"}).status_code == 422
    assert client.get("/api/food", params={"day": "yesterday"}).status_code == 422


def test_my_items_routes(signed_in):
    from app.services import food_items

    it = food_items.remember(UID, "無糖豆漿", 400, {"kcal": 140, "protein": 14, "carbs": 6, "fat": 7}, "label")
    assert client.get("/api/food/items").json()["items"][0]["name"] == "無糖豆漿"
    assert client.delete(f"/api/food/items/{it['id']}").json() == {"deleted": it["id"]}
    assert client.delete(f"/api/food/items/{it['id']}").status_code == 404


def test_targets_routes(signed_in):
    assert client.put("/api/food/targets", json={"kcal": 2300, "protein": 170, "carbs": 230, "fat": 70}).json()["kcal"] == 2300
    assert client.get("/api/food/targets").json()["fat"] == 70
    assert client.put("/api/food/targets", json={"kcal": "2300", "protein": 1, "carbs": 1, "fat": 1}).status_code == 422


def test_food_needs_a_sign_in(sqlite_db):
    assert client.get("/api/food").status_code == 401


def test_the_reason_reaches_the_screen(signed_in, monkeypatch):
    from app.api.routes import food as route

    class Boom:
        def invoke(self, msgs):
            raise RuntimeError("Error code: 429 - {'error': {'code': 'credit_balance_exhausted'}}")

    monkeypatch.setattr(food_estimate, "_estimator", lambda vision: Boom())
    resp = client.post("/api/food/estimate", data={"text": "黑咖啡", "kind": "meal"})
    assert resp.status_code == 502
    assert "額度用完" in resp.json()["detail"]

    assert route.explain(TimeoutError("Request timed out")).startswith("模型回應逾時")
    assert route.explain(ValueError("something odd\nmore")) == "ValueError: something odd"


def test_slot_follows_the_hour_in_taiwan():
    from datetime import datetime

    at = lambda h: datetime(2026, 12, 19, h, 0, tzinfo=clock.TZ)  # noqa: E731
    assert [food.slot_at(at(h)) for h in (7, 12, 16, 19, 23)] == ["breakfast", "lunch", "snack", "dinner", "snack"]


def test_a_log_keeps_the_slot_it_was_given(sqlite_db):
    a = food.add_log("u1", **RICE, slot="breakfast")
    assert a["slot"] == "breakfast"
    assert food.add_log("u1", **RICE)["slot"] in ("breakfast", "lunch", "dinner", "snack")
    with pytest.raises(FoodError):
        food.add_log("u1", **RICE, slot="brunch")


def test_dropping_an_item_recounts_the_entry_and_the_last_one_removes_it(sqlite_db):
    items = [
        {"name": "香蕉", "kcal": 100, "protein": 1, "carbs": 25, "fat": 0.3},
        {"name": "水煮蛋", "kcal": 150, "protein": 12, "carbs": 1, "fat": 10},
    ]
    a = food.add_log("u1", text="早餐", kcal=250, protein=13, carbs=26, fat=10.3, items=items, slot="breakfast")
    left = food.drop_item("u1", a["id"], 0)
    assert [i["name"] for i in left["items"]] == ["水煮蛋"]
    assert (left["kcal"], left["protein"]) == (150, 12)
    assert food.drop_item("u1", a["id"], 5) is None
    assert food.drop_item("someone-else", a["id"], 0) is None
    assert food.drop_item("u1", a["id"], 0) == {"deleted": a["id"]}
    assert food.day_logs("u1", food.today()) == []


def test_an_estimate_says_which_meal(monkeypatch):
    est = food_estimate._Estimate(items=[], slot="lunch")
    assert food_estimate.check(est, "meal")["slot"] == "lunch"
    est = food_estimate._Estimate(items=[], slot="brunch")
    assert food_estimate.check(est, "meal")["slot"] in ("breakfast", "lunch", "dinner", "snack")



BREAKFAST = [
    {"name": "香蕉", "grams": 120, "kcal": 120, "protein": 1.2, "carbs": 30, "fat": 0.4},
    {"name": "Monster", "grams": 500, "kcal": 10, "protein": 0, "carbs": 3, "fat": 0},
    {"name": "水煮蛋", "grams": 100, "kcal": 150, "protein": 12, "carbs": 1, "fat": 10},
]


def _breakfast_logged_as_snack():
    return food.add_log("u1", text="早餐", kcal=280, protein=13.2, carbs=34, fat=10.4, items=BREAKFAST, slot="snack")


def test_moving_a_whole_entry_keeps_it_together(sqlite_db):
    a = _breakfast_logged_as_snack()
    changes = [{"log_id": a["id"], "index": i, "action": "move", "slot": "breakfast"} for i in range(3)]
    assert food.apply_changes("u1", changes) == 1
    logs = food.day_logs("u1", food.today())
    assert [(len(x["items"]), x["slot"]) for x in logs] == [(3, "breakfast")]
    assert food.totals(logs)["kcal"] == 280


def test_moving_one_food_splits_it_off_and_the_numbers_follow(sqlite_db):
    a = _breakfast_logged_as_snack()
    assert food.apply_changes("u1", [{"log_id": a["id"], "index": 1, "action": "move", "slot": "lunch"}]) == 1
    logs = {x["slot"]: x for x in food.day_logs("u1", food.today())}
    assert [i["name"] for i in logs["snack"]["items"]] == ["香蕉", "水煮蛋"] and logs["snack"]["kcal"] == 270
    assert [i["name"] for i in logs["lunch"]["items"]] == ["Monster"] and logs["lunch"]["kcal"] == 10


def test_changing_grams_scales_the_food_and_remove_takes_it_off(sqlite_db):
    a = _breakfast_logged_as_snack()
    food.apply_changes("u1", [
        {"log_id": a["id"], "index": 0, "action": "grams", "grams": 100},
        {"log_id": a["id"], "index": 1, "action": "remove"},
    ])
    log = food.day_logs("u1", food.today())[0]
    assert [i["name"] for i in log["items"]] == ["香蕉", "水煮蛋"]
    assert log["items"][0]["grams"] == 100 and log["items"][0]["kcal"] == 100
    assert log["kcal"] == 250


def test_changes_to_someone_elses_food_or_bad_positions_do_nothing(sqlite_db):
    a = _breakfast_logged_as_snack()
    assert food.apply_changes("intruder", [{"log_id": a["id"], "index": 0, "action": "remove"}]) == 0
    assert food.apply_changes("u1", [{"log_id": a["id"], "index": 9, "action": "remove"}]) == 0
    assert food.apply_changes("u1", [{"log_id": a["id"], "index": 0, "action": "move", "slot": "brunch"}]) == 0
    assert food.day_logs("u1", food.today())[0]["kcal"] == 280


def test_the_plan_keeps_only_real_references(sqlite_db):
    a = _breakfast_logged_as_snack()
    foods = food_edit._foods(food.day_logs("u1", food.today()))
    answer = food_edit._Plan(is_correction=True, changes=[
        food_edit._Change(ref=f"{a['id']}:0", action="move", slot="breakfast"),
        food_edit._Change(ref="999:0", action="remove"),
        food_edit._Change(ref=f"{a['id']}:1", action="grams"),  # no grams given
    ])
    out = food_edit.describe(answer, foods)
    assert out == [{"log_id": a["id"], "index": 0, "action": "move", "name": "香蕉",
                    "slot": "breakfast", "from_slot": "snack", "grams": None, "from_grams": 120}]
    assert food_edit.describe(food_edit._Plan(is_correction=False), foods) is None


def test_a_spoken_correction_comes_back_as_changes_and_applies(signed_in, monkeypatch):
    a = food.add_log(UID, text="早餐", kcal=280, protein=13.2, carbs=34, fat=10.4, items=BREAKFAST, slot="snack")
    answer = food_edit._Plan(is_correction=True, changes=[
        food_edit._Change(ref=f"{a['id']}:{i}", action="move", slot="breakfast") for i in range(3)
    ])
    monkeypatch.setattr(food_edit, "_planner", lambda: _Planner(answer))
    body = client.post("/api/food/estimate", data={"text": "那是早餐不是點心", "kind": "meal"}).json()
    assert body["mode"] == "edit" and len(body["changes"]) == 3
    applied = client.post("/api/food/edits", json={"changes": body["changes"]}).json()
    assert applied == {"applied": 1}
    assert {x["slot"] for x in client.get("/api/food").json()["logs"]} == {"breakfast"}


def test_new_food_is_still_counted_when_something_is_already_logged(signed_in):
    food.add_log(UID, **RICE)
    body = client.post("/api/food/estimate", data={"text": "水煮馬鈴薯 200g", "kind": "meal"}).json()
    assert body["mode"] == "add" and body["totals"]["kcal"] == 148


def test_the_food_day_turns_over_at_midnight_in_taiwan():
    from datetime import date, datetime, timezone

    assert food.today(datetime(2026, 12, 19, 23, 59, tzinfo=clock.TZ)) == date(2026, 12, 19)
    assert food.today(datetime(2026, 12, 20, 0, 1, tzinfo=clock.TZ)) == date(2026, 12, 20)
    assert food.today(datetime(2026, 12, 19, 16, 1, tzinfo=timezone.utc)) == date(2026, 12, 20)  # UTC 16:01 = Taipei 00:01


def test_changing_grams_scales_that_food_and_the_entry_totals(sqlite_db):
    log = food.add_log("u1", text="午餐", kcal=530, protein=50, carbs=62, fat=5.5, items=[
        {"name": "白飯", "grams": 200, "kcal": 280, "protein": 5, "carbs": 62, "fat": 0.5, "source": "tfnd"},
        {"name": "雞胸", "grams": 150, "kcal": 250, "protein": 45, "carbs": 0, "fat": 5, "source": "tfnd"},
    ])
    assert food.apply_changes("u1", [{"log_id": log["id"], "index": 0, "action": "grams", "grams": 100}]) == 1
    after = food.day_logs("u1", food.today())[0]
    assert after["items"][0]["grams"] == 100 and after["items"][0]["kcal"] == 140
    assert after["kcal"] == 390
    assert food.apply_changes("u2", [{"log_id": log["id"], "index": 0, "action": "grams", "grams": 50}]) == 0
