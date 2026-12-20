"""The food log: estimate, save, the day, targets, the report."""
import logging
from datetime import date

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool

from app.api.deps import CurrentUid
from app.models.food import KINDS
from app.schemas.food import EditsWrite, LogPatch, LogWrite, TargetsWrite
from app.services import blobs, food, food_edit, food_estimate, food_items
from app.services.food import FoodError

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/food", tags=["food"])
MAX_PHOTO = 6 * 1024 * 1024
MAX_PHOTOS = 6


def explain(exc: Exception) -> str:
    """One plain line about why the estimate failed, for the screen.

    The one that actually happened — the OpenAI account out of credit — is
    named outright; anything else gets its class and the first line of its
    message, trimmed, so the person can read it back to whoever fixes it."""
    text = str(exc)
    if "insufficient_quota" in text or "credit_balance_exhausted" in text or "no credits" in text.lower():
        return "OpenAI 額度用完了（credit_balance_exhausted）。到 platform.openai.com 的 Billing 儲值後再試。"
    if "rate_limit" in text or "429" in text:
        return "OpenAI 暫時限流（429），等一分鐘再試。"
    if "timed out" in text.lower() or "timeout" in text.lower():
        return "模型回應逾時，再試一次；照片大的話先縮小。"
    first = text.splitlines()[0] if text else ""
    return f"{exc.__class__.__name__}: {first[:160]}" if first else exc.__class__.__name__


def _day(value: str | None) -> date:
    if not value:
        return food.today()
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=422, detail="day must be YYYY-MM-DD")


@router.get("")
def the_day(uid: CurrentUid, day: str | None = Query(default=None)):
    d = _day(day)
    logs = food.day_logs(uid, d)
    return {"day": d.isoformat(), "logs": logs, "totals": food.totals(logs), "targets": food.get_targets(uid)}


@router.post("/estimate")
async def estimate(
    uid: CurrentUid,
    text: str = Form(""),
    kind: str = Form("meal"),
    photo: UploadFile | None = File(default=None),
    photos: list[UploadFile] = File(default=[]),
):
    """Words and/or photos in, numbers out. Several photos are one meal.
    Nothing is saved; the first photo is stored so the save can point at it."""
    if kind not in KINDS:
        raise HTTPException(status_code=422, detail="kind is meal or label")
    files = ([photo] if photo else []) + list(photos or [])
    if len(files) > MAX_PHOTOS:
        raise HTTPException(status_code=422, detail=f"At most {MAX_PHOTOS} photos")
    datas = [await f.read() for f in files]
    if not (text or "").strip() and not any(datas):
        raise HTTPException(status_code=422, detail="Say or show what was eaten")
    if any(len(d) > MAX_PHOTO for d in datas):
        raise HTTPException(status_code=422, detail="Photo too large")
    if any(not (f.content_type or "").startswith("image/") for f in files):
        raise HTTPException(status_code=422, detail="Only image files")
    content_type = files[0].content_type if files else "image/jpeg"
    try:
        # Words alone may be a correction to what's already logged.
        if not datas:
            changes = await run_in_threadpool(food_edit.plan, uid, text)
            if changes:
                return {"mode": "edit", "changes": changes}
        # Off the event loop: the model call and web searches block for seconds.
        result = await run_in_threadpool(food_estimate.estimate, text, datas, content_type, kind, uid)
    except Exception as e:  # noqa: BLE001 — the model is the one thing here that fails in the wild
        log.exception("Food estimate failed")  # the whole traceback, in the logs
        raise HTTPException(status_code=502, detail=explain(e))  # the one line, on the screen
    photo_url = None
    if datas:
        try:
            _, photo_url = await run_in_threadpool(blobs.upload, f"food/{uid[:8]}", datas[0], content_type, ".jpg")
        except Exception:  # noqa: BLE001 — a lost photo should not lose the numbers
            pass
    return {"kind": kind, **result, "photo_url": photo_url, "mode": "add"}


@router.post("/edits")
def apply_edits(req: EditsWrite, uid: CurrentUid):
    """Apply the changes a correction asked for, after the person confirmed."""
    return {"applied": food.apply_changes(uid, [c.model_dump() for c in req.changes])}


@router.post("", status_code=201)
def add_log(req: LogWrite, uid: CurrentUid):
    try:
        return food.add_log(uid, **req.model_dump())
    except FoodError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.patch("/{log_id}")
def update_log(log_id: int, req: LogPatch, uid: CurrentUid):
    try:
        log = food.update_log(uid, log_id, **req.model_dump())
    except FoodError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if log is None:
        raise HTTPException(status_code=404, detail="No such entry")
    return log


@router.delete("/{log_id}/items/{index}")
def drop_item(log_id: int, index: int, uid: CurrentUid):
    out = food.drop_item(uid, log_id, index)
    if out is None:
        raise HTTPException(status_code=404, detail="No such item")
    return out


@router.delete("/{log_id}")
def delete_log(log_id: int, uid: CurrentUid):
    if not food.delete_log(uid, log_id):
        raise HTTPException(status_code=404, detail="No such entry")
    return {"deleted": log_id}


@router.get("/items")
def my_items(uid: CurrentUid):
    """The foods this person has real numbers for."""
    return {"items": food_items.list_items(uid)}


@router.delete("/items/{item_id}")
def forget_item(item_id: int, uid: CurrentUid):
    if not food_items.forget(uid, item_id):
        raise HTTPException(status_code=404, detail="No such item")
    return {"deleted": item_id}


@router.get("/targets")
def get_targets(uid: CurrentUid):
    return food.get_targets(uid)


@router.put("/targets")
def put_targets(req: TargetsWrite, uid: CurrentUid):
    try:
        return food.set_targets(uid, req.model_dump())
    except FoodError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.get("/report")
def the_report(uid: CurrentUid, days: int = Query(default=7, ge=1, le=90)):
    return food.report(uid, days)
