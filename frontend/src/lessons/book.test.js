import { describe, expect, it } from "vitest";
import { itemsToText, parseMarkdown, textToItems, toMarkdown } from "./book";

const SAMPLE = `00 / 3

## Chapters

- Start
- Morning 3

# My book.

Sam

3 pages

~~Rush.~~ Slow down.

01/ 3

Keep it simple.
Really.

02/ 3

## Morning

- [ ] Drink water
- [x] Stretch
- 1\\. Plain point

03/ 3

## Videos

Storage used: 0 of 1024 MB
`;

describe("parseMarkdown", () => {
  it("skips the table of contents and reads title, author and pages", () => {
    const book = parseMarkdown(SAMPLE);
    expect(book.title).toBe("My book.");
    expect(book.author).toBe("Sam");
    expect(book.pages.map((p) => p.type)).toEqual(["quote", "quote", "list", "list"]);
    expect(book.pages[0].text).toBe("~~Rush.~~ Slow down.");
    expect(book.pages[1].text).toBe("Keep it simple.\nReally.");
  });

  it("keeps checkboxes and plain bullets apart, drops the storage line", () => {
    const [, , morning, videos] = parseMarkdown(SAMPLE).pages;
    expect(morning.title).toBe("Morning");
    expect(morning.items).toEqual([
      { text: "Drink water", done: false },
      { text: "Stretch", done: true },
      { text: "1. Plain point", done: null },
    ]);
    expect(videos.items).toEqual([]);
  });

  it("returns null when there is no title", () => {
    expect(parseMarkdown("just text")).toBeNull();
  });
});

describe("round trips", () => {
  it("survives export and import", () => {
    const book = parseMarkdown(SAMPLE);
    expect(parseMarkdown(toMarkdown(book))).toEqual(book);
  });

  it("list editor text keeps the ticks", () => {
    const items = [{ text: "a", done: true }, { text: "b", done: false }, { text: "c", done: null }];
    expect(textToItems(itemsToText(items))).toEqual(items);
  });
});
