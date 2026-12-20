// Turns the exported Markdown of the old e-book into a book object, and back.
// Pages in the export are separated by counter lines like "12/ 69"; a page
// that starts with "## Title" is a list, anything else is a quote.

const COUNTER = /^\s*\d+\s*\/\s*\d+\s*$/;
const BOX = /^\[( |x|X)\]\s*/;

function listItem(line) {
  const text = line.replace(/^\s*-\s*/, "").replace(/\\\./g, ".").trim();
  const box = text.match(BOX);
  if (box) return { text: text.replace(BOX, ""), done: box[1] !== " " };
  return { text, done: null };
}

function toPage(lines) {
  const kept = lines.map((l) => l.trimEnd()).filter((l) => l.trim());
  if (!kept.length) return null;
  if (kept[0].startsWith("## ")) {
    const items = kept
      .slice(1)
      .filter((l) => !/^Storage used/.test(l.trim()))
      .map(listItem)
      .filter((i) => i.text);
    return { type: "list", title: kept[0].slice(3).trim(), text: "", items };
  }
  return { type: "quote", text: kept.map((l) => l.trim()).join("\n"), title: "", items: [] };
}

export function parseMarkdown(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => l.startsWith("# "));
  if (start < 0) return null;
  const title = lines[start].slice(2).trim();

  let i = start + 1;
  const next = () => {
    while (i < lines.length && !lines[i].trim()) i++;
  };
  next();
  const author = i < lines.length && !COUNTER.test(lines[i]) ? lines[i++].trim() : "";
  next();
  if (/^\d+\s+pages$/.test((lines[i] || "").trim())) i++;

  const pages = [];
  let chunk = [];
  for (; i < lines.length; i++) {
    if (COUNTER.test(lines[i])) {
      const page = toPage(chunk);
      if (page) pages.push(page);
      chunk = [];
    } else {
      chunk.push(lines[i]);
    }
  }
  const last = toPage(chunk);
  if (last) pages.push(last);
  return { title, author, pages };
}

export function toMarkdown(book) {
  const out = [`# ${book.title}`, "", book.author, ""];
  book.pages.forEach((p, n) => {
    if (p.type === "list") {
      out.push(`## ${p.title}`, "");
      for (const it of p.items) {
        const box = it.done === null || it.done === undefined ? "" : it.done ? "[x] " : "[ ] ";
        out.push(`- ${box}${it.text}`);
      }
    } else {
      out.push(p.text);
    }
    out.push("", `${String(n + 1).padStart(2, "0")}/ ${book.pages.length}`, "");
  });
  return out.join("\n");
}

// The list editor shows items one per line, "[ ]" / "[x]" for checkboxes.
export function itemsToText(items) {
  return items
    .map((it) => (it.done === null || it.done === undefined ? "" : it.done ? "[x] " : "[ ] ") + it.text)
    .join("\n");
}

export function textToItems(text) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => listItem(l));
}
