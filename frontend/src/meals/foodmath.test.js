import { describe, expect, it } from "vitest";
import { bySlot, shiftDay, cleanItems, dropItem, editGrams, editItem, manualItem, progress, scale, sumItems } from "./foodmath";

const est = {
  items: [{ name: "白飯", grams: 200, kcal: 280, protein: 5, carbs: 62, fat: 0.5 }],
  totals: { kcal: 280, protein: 5, carbs: 62, fat: 0.5 },
  note: "x",
};

describe("scale", () => {
  it("scales items and totals, rounding kcal to whole and grams to one decimal", () => {
    const less = scale(est, 0.75);
    expect(less.totals).toEqual({ kcal: 210, protein: 3.8, carbs: 46.5, fat: 0.4 });
    expect(less.items[0].grams).toBe(150);
    expect(less.note).toBe("x");
    expect(scale(est, 1.5).totals.kcal).toBe(420);
  });

  it("copes with an empty estimate", () => {
    expect(scale({ items: [], totals: {} }, 2).totals).toEqual({ kcal: 0, protein: 0, carbs: 0, fat: 0 });
  });
});

describe("progress", () => {
  it("caps the bar at full and reports what is left or over", () => {
    expect(progress(1250, 2500)).toEqual({ pct: 0.5, remaining: 1250 });
    expect(progress(2600, 2500)).toEqual({ pct: 1, remaining: -100 });
    expect(progress(100, 0)).toEqual({ pct: 0, remaining: -100 });
  });
});

describe("editing items", () => {
  const two = {
    items: [
      { name: "黑咖啡", grams: 300, kcal: 117, protein: 2.7, carbs: 24.6, fat: 1.2, source: "tfnd", matched: "咖啡" },
      { name: "糖包", grams: 5, kcal: 20, protein: 0, carbs: 5, fat: 0, source: "model", matched: null },
    ],
    totals: { kcal: 137, protein: 2.7, carbs: 29.6, fat: 1.2 },
    source: "mixed",
  };

  it("lets a field go to zero — or blank while typing — and re-sums", () => {
    const zero = editItem(two, 0, "kcal", "0");
    expect(zero.totals.kcal).toBe(20);
    expect(zero.items[0].source).toBe("model");
    const blank = editItem(two, 0, "carbs", "");
    expect(blank.totals.carbs).toBe(5);
    expect(blank.items[0].carbs).toBe("");
  });

  it("scales an item's numbers with new grams, from its first figures", () => {
    let e = editGrams(two, 0, "1");
    e = editGrams(e, 0, "15");
    e = editGrams(e, 0, "150");
    expect(e.items[0]).toMatchObject({ grams: "150", kcal: 59, protein: 1.4, carbs: 12.3, fat: 0.6 });
    expect(e.totals.kcal).toBe(79);
    expect(editGrams(e, 0, "").items[0].kcal).toBe(59);
    expect(cleanItems(e.items)[0].base).toBeUndefined();
  });

  it("drops an item and re-sums", () => {
    const one = dropItem(two, 0);
    expect(one.items).toHaveLength(1);
    expect(one.totals).toEqual({ kcal: 20, protein: 0, carbs: 5, fat: 0 });
  });

  it("cleans typed strings into numbers for saving", () => {
    const cleaned = cleanItems([{ name: "x", grams: "", kcal: "12.5", protein: "abc", carbs: 1, fat: "0" }]);
    expect(cleaned[0]).toMatchObject({ grams: 0, kcal: 12.5, protein: 0, carbs: 1, fat: 0 });
    expect(sumItems(cleaned).kcal).toBe(13);
  });
});

describe("bySlot", () => {
  it("lists each meal's foods with totals, and keeps where each came from", () => {
    const logs = [
      { id: 1, slot: "breakfast", text: "早餐", items: [
        { name: "香蕉", kcal: 100, protein: 1, carbs: 25, fat: 0.3 },
        { name: "蛋", kcal: 150, protein: 12, carbs: 1, fat: 10 },
      ] },
      { id: 2, slot: "dinner", text: "雞胸", items: [], kcal: 250, protein: 45, carbs: 0, fat: 5 },
    ];
    const m = bySlot(logs);
    expect(m.breakfast.items.map((i) => [i.name, i.logId, i.index])).toEqual([["香蕉", 1, 0], ["蛋", 1, 1]]);
    expect(m.breakfast.totals).toEqual({ kcal: 250, protein: 13, carbs: 26, fat: 10.3 });
    expect(m.dinner.items).toEqual([{ name: "雞胸", kcal: 250, protein: 45, carbs: 0, fat: 5, logId: 2, index: null }]);
    expect(m.lunch.items).toEqual([]);
  });
});

describe("shiftDay", () => {
  it("steps across month and year ends", () => {
    expect(shiftDay("2026-12-20", -1)).toBe("2026-12-19");
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("manualItem", () => {
  it("turns the typed form into an item, blanks as zero", () => {
    expect(manualItem({ name: " 牛奶 ", grams: "50", kcal: "32", protein: "1.6", carbs: "", fat: "1.8" }))
      .toEqual({ name: "牛奶", grams: 50, kcal: 32, protein: 1.6, carbs: 0, fat: 1.8, source: "model" });
  });

  it("needs a name", () => {
    expect(manualItem({ name: "  ", kcal: "10" })).toBeNull();
  });
});
