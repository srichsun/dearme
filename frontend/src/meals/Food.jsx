import { useEffect, useRef, useState } from "react";
import { authFetch, getJSON, postJSON } from "../api";
import { MicIcon, StopIcon } from "../icons";
import { transcribe, useLiveCaption, useRecorder } from "../speech";
import FoodReport from "./FoodReport";
import { NUTRIENTS, SLOTS, bySlot, shiftDay, cleanItems, dropItem, editGrams, editItem, manualItem, progress, scale, shrinkImage, sumItems } from "./foodmath";
import { appendSpoken } from "./flow";
import { useLang } from "./i18n";

async function send(path, method, body) {
  const res = await authFetch(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.ok ? res.json() : null;
}

// The server takes this many photos for one meal.
const MAX_PHOTOS = 6;

const SOURCE_KEY = { tfnd: "fromTable", model: "fromModel", label: "fromLabel", brand: "fromBrand", saved: "fromSaved" };

// The food log. Say it, type it, or shoot it; the numbers come back in a
// few seconds, get nudged if they look off, and land on the day's bars.
export default function Food() {
  const { t, lang } = useLang();
  const live = useLiveCaption(lang === "en" ? "en-US" : "zh-TW");
  const sourceLabel = (source) => t(SOURCE_KEY[source] || "fromModel");
  const [day, setDay] = useState(null); // {day, logs, totals, targets}
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState([]); // [{file, preview}], several are one meal
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const [est, setEst] = useState(null); // the preview waiting to be saved
  const [changes, setChanges] = useState(null); // a spoken correction waiting to be applied
  const [editingTargets, setEditingTargets] = useState(false);
  const [targetDraft, setTargetDraft] = useState(null);
  const [view, setView] = useState("day"); // "day" | "report"
  const [myFoods, setMyFoods] = useState(null); // null = closed
  const mealPhotoRef = useRef(null);

  // null = today (the server's food day); otherwise an earlier "YYYY-MM-DD".
  const [viewDay, setViewDay] = useState(null);
  const [today, setToday] = useState(null);

  async function load(d = viewDay) {
    const res = await getJSON(d ? `/api/food?day=${d}` : "/api/food");
    if (!res) return;
    setDay(res);
    if (!d) setToday(res.day);
  }
  useEffect(() => {
    load(viewDay);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewDay]);
  // Back in front after the day turned over: show the new, empty today.
  useEffect(() => {
    const again = () => document.visibilityState === "visible" && !viewDay && load(null);
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewDay]);

  function goDay(days) {
    const next = shiftDay(day?.day || today, days);
    setViewDay(today && next >= today ? null : next);
  }

  const recorder = useRecorder(
    async (blob) => {
      live.stop();
      setListening(true);
      try {
        const heard = await transcribe(blob);
        setText((prev) => appendSpoken(prev, heard || live.latest()));
      } catch {
        setText((prev) => appendSpoken(prev, live.latest())); // keep what the preview heard
      } finally {
        live.clear();
        setListening(false);
      }
    },
    { stopAfterSilence: 1500 },
  );

  // Free each preview's memory when it is dropped or the screen goes.
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => () => photosRef.current.forEach((p) => URL.revokeObjectURL(p.preview)), []);

  async function pickPhotos(files) {
    const list = Array.from(files || []).slice(0, MAX_PHOTOS);
    if (!list.length) return;
    const added = await Promise.all(list.map(async (f) => {
      const small = await shrinkImage(f);
      return { file: small, preview: URL.createObjectURL(small) };
    }));
    setPhotos((now) => {
      const all = [...now, ...added];
      all.slice(MAX_PHOTOS).forEach((p) => URL.revokeObjectURL(p.preview));
      return all.slice(0, MAX_PHOTOS);
    });
  }

  function dropPhoto(idx) {
    setPhotos((now) => {
      URL.revokeObjectURL(now[idx].preview);
      return now.filter((_, i) => i !== idx);
    });
  }

  function clearPhotos() {
    photos.forEach((p) => URL.revokeObjectURL(p.preview));
    setPhotos([]);
  }

  async function estimate() {
    if (busy || (!text.trim() && !photos.length)) return;
    setBusy(true);
    setError("");
    const form = new FormData();
    form.append("text", text.trim());
    form.append("kind", "meal");
    photos.forEach((p, n) => form.append("photos", p.file, `photo${n}.jpg`));
    const res = await authFetch("/api/food/estimate", { method: "POST", body: form });
    setBusy(false);
    if (!res.ok) {
      // The server says why in `detail`; show that, not a generic line.
      let why = "";
      try {
        why = (await res.json()).detail || "";
      } catch {
        /* no body */
      }
      setError(why ? `${t("estimateFailed")} — ${why}` : `${t("estimateFailed")} (HTTP ${res.status})`);
      return;
    }
    const body = await res.json();
    if (body.mode === "edit") {
      setEst(null);
      setChanges(body.changes);
    } else {
      setChanges(null);
      setEst(body);
    }
  }

  async function applyChanges() {
    if (!changes || busy) return;
    setBusy(true);
    const ok = await send("/api/food/edits", "POST", { changes });
    setBusy(false);
    if (!ok) {
      setError(t("saveFailed"));
      return;
    }
    setChanges(null);
    setText("");
    load();
  }

  function changeLine(c) {
    if (c.action === "move") return `${c.name}：${t(c.from_slot)} → ${t(c.slot)}`;
    if (c.action === "grams") return `${c.name}：${c.from_grams ?? "?"} g → ${c.grams} g`;
    return `${c.name}：${t("removeFood")}`;
  }

  async function save() {
    if (!est || busy) return;
    setBusy(true);
    const items = cleanItems(est.items);
    const { ok } = await postJSON("/api/food", {
      text: text.trim() || items.map((i) => i.name).join("、") || "—",
      ...sumItems(items),
      kind: est.kind || "meal",
      source: est.source,
      items,
      photo_url: est.photo_url || null,
      slot: est.slot,
    });
    setBusy(false);
    if (!ok) {
      setError(t("saveFailed"));
      return;
    }
    setEst(null);
    setText("");
    clearPhotos();
    load();
  }

  // A food typed in by hand, straight into one meal.
  async function addManual(slot, form) {
    const item = manualItem(form);
    if (!item) return false;
    const { ok } = await postJSON("/api/food", {
      text: item.name, ...sumItems([item]), kind: "meal", source: "model", items: [item], slot,
    });
    if (!ok) {
      setError(t("saveFailed"));
      return false;
    }
    load();
    return true;
  }

  // New grams for a logged food; the server scales its numbers.
  async function changeGrams(item, value) {
    const grams = Number(value);
    if (!(grams > 0) || grams === Number(item.grams)) return;
    const ok = await send("/api/food/edits", "POST", { changes: [{ log_id: item.logId, index: item.index, action: "grams", grams }] });
    if (!ok) setError(t("saveFailed"));
    load();
  }

  // One food out of a meal; an old entry with no breakdown goes whole.
  async function removeFood(item) {
    const path = item.index === null ? `/api/food/${item.logId}` : `/api/food/${item.logId}/items/${item.index}`;
    if (await send(path, "DELETE")) load();
  }

  async function saveTargets() {
    const saved = await send("/api/food/targets", "PUT", targetDraft);
    if (saved) {
      setDay((d) => ({ ...d, targets: saved }));
      setEditingTargets(false);
    }
  }

  async function openMyFoods() {
    const d = await getJSON("/api/food/items");
    setMyFoods(d?.items || []);
  }

  async function forgetFood(id) {
    const ok = await send(`/api/food/items/${id}`, "DELETE");
    if (ok) setMyFoods((f) => f.filter((x) => x.id !== id));
  }

  if (view === "report") return <FoodReport onBack={() => setView("day")} />;

  return (
    <section className="screen">
      {/* which day: today unless the person steps back */}
      <div className="daynav">
        <button type="button" className="clear" onClick={() => goDay(-1)} aria-label={t("prevDay")}>‹</button>
        <span>{viewDay ? viewDay.slice(5).replace("-", "/") : t("today")}</span>
        <button type="button" className="clear" onClick={() => goDay(1)} disabled={!viewDay} aria-label={t("nextDay")}>›</button>
      </div>

      {!viewDay && (
      <>
      {/* input */}
      <div className="panel">
        <div className="writer">
          {/* While recording, the live words show in the box itself; the
              transcriber's text replaces them when the recording stops. */}
          <textarea
            rows={3}
            value={recorder.recording || listening ? appendSpoken(text, live.caption) : text}
            readOnly={recorder.recording || listening}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("foodPh")}
          />
          <button
            type="button"
            className={"mic" + (recorder.recording ? " on" : "") + (listening ? " busy" : "")}
            disabled={listening}
            onClick={() => {
              if (!recorder.recording) live.start();
              recorder.toggle();
            }}
            aria-label={recorder.recording ? t("stop") : t("speak")}
          >
            {recorder.recording ? <StopIcon /> : <MicIcon />}
          </button>
        </div>
        {listening && <p className="hint working">{t("listening")}<span className="dots"><i /><i /><i /></span></p>}
        <div className="photorow">
          {/* One button: the model tells a plate from a nutrition label. No
              `capture`, so iOS offers camera, library, or a file. */}
          <button type="button" className="ghost" onClick={() => mealPhotoRef.current?.click()}>📷 {t("photo")}</button>
          <input ref={mealPhotoRef} type="file" accept="image/*" multiple hidden onChange={(e) => { pickPhotos(e.target.files); e.target.value = ""; }} />
          {photos.map((p, idx) => (
            <span className="photopick" key={p.preview}>
              <img src={p.preview} alt="" />
              <button type="button" className="habitdel" onClick={() => dropPhoto(idx)}>×</button>
            </span>
          ))}
          <button type="button" className="primary" onClick={estimate} disabled={busy || (!text.trim() && !photos.length)} style={{ marginLeft: "auto" }}>
            {busy && !est && !changes ? t("estimating") : t("send")}
          </button>
        </div>
        {error && <p className="qerror">{error}</p>}

        {changes && (
          <div className="estimate">
            <p className="qnum">{t("changesTitle")}</p>
            <ul className="mealitems">
              {changes.map((c, idx) => <li key={idx}><span>{changeLine(c)}</span></li>)}
            </ul>
            <div className="qafoot">
              <button type="button" className="ghost" onClick={() => setChanges(null)}>{t("discard")}</button>
              <button type="button" className="primary" onClick={applyChanges} disabled={busy} style={{ marginLeft: "auto" }}>
                {busy ? t("saving") : t("applyChanges")}
              </button>
            </div>
          </div>
        )}
        {est && (
          <div className="estimate">
            <div className="esttotals">
              {NUTRIENTS.map((n) => (
                <div key={n} className="estnum">
                  <span>{t(n)}</span>
                  <b>{est.totals[n]}</b>
                </div>
              ))}
            </div>
            <ul className="estitems editable">
              {est.items.map((i, idx) => (
                <li key={idx}>
                  <div className="itemhead">
                    <span className="itemname">
                      {i.name}{" "}
                      <input
                        className="gramsin"
                        type="text"
                        inputMode="decimal"
                        aria-label="g"
                        value={i.grams}
                        onChange={(e) => setEst((est0) => editGrams(est0, idx, e.target.value))}
                      />
                      <small> g</small>
                    </span>
                    <em className={"src " + i.source}>{sourceLabel(i.source)}</em>
                    <button type="button" className="habitdel" aria-label={t("del")} onClick={() => setEst((e) => dropItem(e, idx))}>×</button>
                  </div>
                  <div className="itemnums">
                    {NUTRIENTS.map((n) => (
                      <label key={n}>
                        <span>{n === "kcal" ? "kcal" : n[0].toUpperCase()}</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={i[n]}
                          onChange={(e) => setEst((est0) => editItem(est0, idx, n, e.target.value))}
                        />
                      </label>
                    ))}
                  </div>
                  {i.matched && i.source !== "tfnd" && i.source !== "saved" && <small className="matchnote">{i.matched}</small>}
                  {i.url && <a className="matchnote" href={i.url} target="_blank" rel="noreferrer">{t("sourceLink")}</a>}
                </li>
              ))}
            </ul>
            {est.note && <p className="hint">{est.note}</p>}
            <div className="chips">
              {SLOTS.map((slot) => (
                <button type="button" key={slot} className={"chip" + (est.slot === slot ? " on" : "")} onClick={() => setEst((e) => ({ ...e, slot }))}>
                  {t(slot)}
                </button>
              ))}
            </div>
            <div className="qafoot">
              <button type="button" className="ghost" onClick={() => setEst((e) => scale(e, 0.75))}>{t("less")}</button>
              <button type="button" className="ghost" onClick={() => setEst((e) => scale(e, 1.5))}>{t("more")}</button>
              <button type="button" className="ghost" onClick={() => setEst(null)}>{t("discard")}</button>
              <button type="button" className="primary" onClick={save} disabled={busy} style={{ marginLeft: "auto" }}>
                {busy ? t("saving") : t("saveLog")}
              </button>
            </div>
          </div>
        )}
      </div>

      </>
      )}
      {/* the day's bars */}
      <div className="panel">
        <div className="listhead">
          <p className="qnum">{viewDay ? t("intake") : t("foodToday")}</p>
          <span className="rowbtns">
            <button type="button" className="clear" onClick={() => setView("report")}>{t("report")}</button>
            <button type="button" className="clear" onClick={() => (myFoods ? setMyFoods(null) : openMyFoods())}>{t("myFoods")}</button>
            <button
              type="button"
              className="clear"
              onClick={() => {
                setTargetDraft(day?.targets || {});
                setEditingTargets((e) => !e);
              }}
            >
              {t("targets")}
            </button>
          </span>
        </div>
        {day && !editingTargets && (
          <div className="bars">
            {NUTRIENTS.map((n) => {
              const { pct, remaining } = progress(day.totals[n], day.targets[n]);
              return (
                <div className={"bar " + n} key={n}>
                  <div className="barhead">
                    <span>{t(n)}</span>
                    <b>
                      {Math.round(day.totals[n])}
                      <small> / {day.targets[n]}{n === "kcal" ? "" : " g"}</small>
                    </b>
                  </div>
                  <span className="track"><i style={{ width: `${pct * 100}%` }} /></span>
                  <small className={"remain" + (remaining < 0 ? " over" : "")}>
                    {remaining < 0 ? `${t("over")} ${-remaining}` : `${t("left")} ${remaining}`}
                  </small>
                </div>
              );
            })}
          </div>
        )}
        {editingTargets && targetDraft && (
          <div className="targets">
            {NUTRIENTS.map((n) => (
              <label key={n}>
                <span>{t(n)}{n === "kcal" ? "" : " (g)"}</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={targetDraft[n] ?? ""}
                  onChange={(e) => setTargetDraft((d) => ({ ...d, [n]: Number(e.target.value) }))}
                />
              </label>
            ))}
            <button type="button" className="primary" onClick={saveTargets}>{t("saveTargets")}</button>
          </div>
        )}
      </div>

      {myFoods && (
        <div className="panel">
          <p className="qnum">{t("myFoods")}</p>
          <p className="note">{t("myFoodsHint")}</p>
          {myFoods.length === 0 ? (
            <p className="hint">{t("noFoods")}</p>
          ) : (
            <ul className="clips">
              {myFoods.map((f) => (
                <li key={f.id}>
                  <span className="habittext" style={{ display: "grid" }}>
                    <span>{f.name} <em className={"src " + f.source}>{sourceLabel(f.source)}</em></span>
                    <small className="foodmacros">{t("per100")}: {Math.round(f.kcal)} kcal · P {Math.round(f.protein)} · C {Math.round(f.carbs)} · F {Math.round(f.fat)} · {f.serving_g} g</small>
                  </span>
                  <button type="button" className="habitdel" aria-label={t("del")} onClick={() => forgetFood(f.id)}>×</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* the day as four meals */}
      {day && (
        <div className="meallist">
          {Object.entries(bySlot(day.logs)).map(([slot, meal]) => (
            <div className="panel foodlog" key={slot}>
              <div className="foodhead">
                <b>{t(slot)}</b>
                <span>{meal.totals.kcal} <small>kcal</small></span>
              </div>
              {meal.items.length === 0 ? (
                <p className="hint">—</p>
              ) : (
                <>
                  <p className="foodmacros">P {meal.totals.protein} · C {meal.totals.carbs} · F {meal.totals.fat}</p>
                  <ul className="mealitems">
                    {meal.items.map((i) => (
                      <li key={`${i.logId}-${i.index}`}>
                        <span>
                          {i.name}
                          {i.grams && i.index !== null ? (
                            <small>
                              {" "}
                              <input
                                key={`${i.logId}-${i.index}-${i.grams}`}
                                className="gramsin"
                                type="text"
                                inputMode="decimal"
                                aria-label="g"
                                defaultValue={i.grams}
                                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                                onBlur={(e) => changeGrams(i, e.target.value)}
                              />{" "}g
                            </small>
                          ) : i.grams ? <small> {i.grams} g</small> : null}
                          <small className="foodmacros"> {Math.round(i.kcal)} kcal · P {Math.round(i.protein)} · C {Math.round(i.carbs)} · F {Math.round(i.fat)}</small>
                        </span>
                        <button type="button" className="habitdel" aria-label={t("del")} onClick={() => removeFood(i)}>×</button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {!viewDay && <ManualAdd t={t} onAdd={(form) => addManual(slot, form)} />}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

const BLANK = { name: "", grams: "", kcal: "", protein: "", carbs: "", fat: "" };

// A small form under a meal: name, grams and the four numbers, by hand.
function ManualAdd({ t, onAdd }) {
  const [form, setForm] = useState(null);
  if (!form) {
    return <button type="button" className="clear addmanual" onClick={() => setForm(BLANK)}>{t("addItem")}</button>;
  }
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  async function submit(e) {
    e.preventDefault();
    if (await onAdd(form)) setForm(null);
  }
  return (
    <form className="manualadd" onSubmit={submit}>
      <div className="manualname">
        <input autoFocus placeholder={t("itemName")} value={form.name} onChange={set("name")} />
        <input className="gramsin" inputMode="decimal" placeholder="g" value={form.grams} onChange={set("grams")} />
        <small>g</small>
      </div>
      <div className="itemnums">
        {NUTRIENTS.map((n) => (
          <label key={n}>
            <span>{n === "kcal" ? "kcal" : n[0].toUpperCase()}</span>
            <input type="text" inputMode="decimal" value={form[n]} onChange={set(n)} />
          </label>
        ))}
      </div>
      <div className="manualbtns">
        <button type="button" className="clear" onClick={() => setForm(null)}>{t("cancel")}</button>
        <button type="submit" className="primary" disabled={!form.name.trim()}>{t("addIt")}</button>
      </div>
    </form>
  );
}
