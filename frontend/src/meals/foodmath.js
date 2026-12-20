// Pure helpers for the food screens.

export const NUTRIENTS = ["kcal", "protein", "carbs", "fat"];

// The API's rounding: kcal whole, grams to one decimal.
export const roundNutrient = (n, v) => (n === "kcal" ? Math.round(v) : Math.round(v * 10) / 10);

// Scale a whole estimate (items and totals) by a factor: "less" is ×0.75,
// "more" ×1.5. Rounded the way the API rounds.
export function scale(est, factor) {
  const r = roundNutrient;
  const items = (est.items || []).map((i) => {
    const out = { ...i, grams: Math.round((i.grams || 0) * factor) };
    for (const n of NUTRIENTS) out[n] = r(n, (i[n] || 0) * factor);
    return out;
  });
  const totals = {};
  for (const n of NUTRIENTS) totals[n] = r(n, (est.totals?.[n] || 0) * factor);
  return { ...est, items, totals };
}

// 0..1 of the target, capped at 1 for the bar; and the signed remainder.
export function progress(eaten, target) {
  const t = target || 0;
  const pct = t > 0 ? Math.min(1, (eaten || 0) / t) : 0;
  return { pct, remaining: Math.round(t - (eaten || 0)) };
}

// Shrink a photo in the browser before upload: longest side ≤ 1280 px,
// JPEG ~0.8. Returns a Blob; falls back to the original if anything fails.
export async function shrinkImage(file, maxSide = 1280) {
  try {
    const bitmap = await createImageBitmap(file);
    const ratio = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (ratio === 1 && file.size < 1_000_000) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * ratio);
    canvas.height = Math.round(bitmap.height * ratio);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.8));
    return blob || file;
  } catch {
    return file;
  }
}

// Totals from the items, rounded the way the API rounds. Blank fields count
// as zero while the person is still typing.
export function sumItems(items) {
  const totals = {};
  for (const n of NUTRIENTS) {
    const sum = (items || []).reduce((acc, i) => acc + (Number(i[n]) || 0), 0);
    totals[n] = roundNutrient(n, sum);
  }
  return totals;
}

// One field of one item changed by hand: keep the text as typed (so "" and
// "0." survive), mark the item as edited, recompute totals.
export function editItem(est, index, field, value) {
  const items = est.items.map((it, i) => (i === index ? { ...it, [field]: value, base: undefined, source: "model", matched: null } : it));
  return { ...est, items, totals: sumItems(items), source: "mixed" };
}

// New grams for one item: its numbers scale from the first figures it had,
// so typing 1 → 15 → 150 doesn't pile up rounding. Blank keeps the numbers.
export function editGrams(est, index, value) {
  const items = est.items.map((it, i) => {
    if (i !== index) return it;
    const base = it.base || it;
    const g = Number(value);
    if (value === "" || !(g > 0) || !(Number(base.grams) > 0)) return { ...it, grams: value, base };
    const out = { ...it, grams: value, base, source: "model", matched: null };
    for (const n of NUTRIENTS) out[n] = roundNutrient(n, (Number(base[n]) || 0) * (g / Number(base.grams)));
    return out;
  });
  return { ...est, items, totals: sumItems(items), source: "mixed" };
}

export function dropItem(est, index) {
  const items = est.items.filter((_, i) => i !== index);
  return { ...est, items, totals: sumItems(items) };
}

// Numbers for saving: every item field a real number.
export function cleanItems(items) {
  return (items || []).map((it) => {
    const { base, ...out } = it;
    for (const n of [...NUTRIENTS, "grams"]) out[n] = Number(it[n]) || 0;
    return out;
  });
}

// A food typed in by hand: the item to save, or null without a name.
export function manualItem(form) {
  const name = (form.name || "").trim();
  if (!name) return null;
  const [item] = cleanItems([{ ...form, name, source: "model" }]);
  return item;
}

export const SLOTS = ["breakfast", "lunch", "dinner", "snack"];

// A day's entries as four meals: each a flat list of the foods eaten and
// their totals. Every food remembers its entry and position so it can be
// removed alone; an old entry with no breakdown shows as one line.
export function bySlot(logs) {
  const out = Object.fromEntries(SLOTS.map((s) => [s, { items: [], totals: sumItems([]) }]));
  for (const l of logs || []) {
    const meal = out[l.slot] || out.snack;
    const items = l.items?.length ? l.items : [{ name: l.text, kcal: l.kcal, protein: l.protein, carbs: l.carbs, fat: l.fat }];
    items.forEach((it, index) => meal.items.push({ ...it, logId: l.id, index: l.items?.length ? index : null }));
  }
  for (const s of SLOTS) out[s].totals = sumItems(out[s].items);
  return out;
}

// "2026-12-20" moved by whole days, as a date string again.
export function shiftDay(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}
