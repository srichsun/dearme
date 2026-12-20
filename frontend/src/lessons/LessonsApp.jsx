import { useEffect, useRef, useState } from "react";
import "./lessons.css";
import { authFetch, getJSON } from "../api";
import { onAuthChange, signInWithGoogle, signOutUser } from "../firebase";
import { itemsToText, parseMarkdown, textToItems, toMarkdown } from "./book";

// The lessons book, at /lessons. One page at a time, like the e-book it came
// from. Content lives behind sign-in (/api/lessons), never in the bundle.

const PLACE = "lessons.page";

async function saveBook(book) {
  try {
    const res = await authFetch("/api/lessons", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(book),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// "~~old~~ new" shows the old words struck through.
function Strikes({ text }) {
  return text.split(/(~~[^~]+~~)/).map((part, n) =>
    part.startsWith("~~") && part.endsWith("~~") ? <s key={n}>{part.slice(2, -2)}</s> : part,
  );
}

function Importer({ onBook }) {
  const [error, setError] = useState("");
  async function pick(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const book = parseMarkdown(await file.text());
    if (!book || !book.pages.length) return setError("讀不懂這個檔案，要是電子書下載的 .md 檔");
    if (!(await saveBook(book))) return setError("儲存失敗，再試一次");
    onBook(book);
  }
  return (
    <main className="l-center">
      <h1>匯入你的書</h1>
      <p className="l-soft">選電子書下載的 .md 檔，內容只存在你的帳號裡。</p>
      <label className="l-btn">
        選擇檔案
        <input type="file" accept=".md,text/markdown,text/plain" onChange={pick} hidden />
      </label>
      {error && <p className="l-error">{error}</p>}
    </main>
  );
}

function Editor({ page, onSave, onCancel }) {
  const [title, setTitle] = useState(page.title);
  const [text, setText] = useState(page.type === "list" ? itemsToText(page.items) : page.text);
  function save() {
    if (page.type === "list") onSave({ ...page, title: title.trim(), items: textToItems(text) });
    else onSave({ ...page, text: text.trim() });
  }
  return (
    <div className="l-editor">
      {page.type === "list" && (
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="標題" />
      )}
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={page.type === "list" ? 12 : 6} autoFocus />
      {page.type === "list" && <p className="l-soft small">一行一項；開頭寫 [ ] 變成可以打勾的項目。</p>}
      <div className="l-row">
        <button className="l-btn" onClick={save}>儲存</button>
        <button className="l-link" onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}

function Page({ page, onChange }) {
  if (page.type === "quote") {
    return (
      <blockquote className="l-quote">
        {page.text.split("\n").map((line, n) => (
          <p key={n}><Strikes text={line} /></p>
        ))}
      </blockquote>
    );
  }
  const toggle = (n) =>
    onChange({ ...page, items: page.items.map((it, i) => (i === n ? { ...it, done: !it.done } : it)) });
  const anyTicked = page.items.some((it) => it.done === true);
  return (
    <div className="l-list">
      <h2>{page.title}</h2>
      <ul>
        {page.items.map((it, n) =>
          it.done === null || it.done === undefined ? (
            <li key={n}>{it.text}</li>
          ) : (
            <li key={n} className={"l-check" + (it.done ? " done" : "")} onClick={() => toggle(n)}>
              <span className="l-box">{it.done ? "✓" : ""}</span>
              {it.text}
            </li>
          ),
        )}
      </ul>
      {anyTicked && (
        <button
          className="l-link"
          onClick={() => onChange({ ...page, items: page.items.map((it) => (it.done ? { ...it, done: false } : it)) })}
        >
          全部取消勾
        </button>
      )}
    </div>
  );
}

function Reader({ book, setBook, onReimport }) {
  // -1 is the cover.
  const [at, setAt] = useState(() => {
    const saved = Number(localStorage.getItem(PLACE));
    return Number.isInteger(saved) && saved >= -1 && saved < book.pages.length ? saved : -1;
  });
  const [editing, setEditing] = useState(false);
  const [toc, setToc] = useState(false);
  const [failed, setFailed] = useState(false);
  const touch = useRef(null);
  const last = book.pages.length - 1;
  const go = (n) => {
    setEditing(false);
    setAt(Math.max(-1, Math.min(last, n)));
  };

  useEffect(() => localStorage.setItem(PLACE, String(at)), [at]);
  useEffect(() => {
    const onKey = (e) => {
      if (editing || e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT") return;
      if (e.key === "ArrowRight") go(at + 1);
      if (e.key === "ArrowLeft") go(at - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Show the change at once; put it back if the save fails.
  async function commit(next) {
    const before = book;
    setBook(next);
    setFailed(false);
    if (!(await saveBook(next))) {
      setBook(before);
      setFailed(true);
    }
  }
  const replacePage = (page) => commit({ ...book, pages: book.pages.map((p, i) => (i === at ? page : p)) });
  function addPage(type) {
    const page = { type, text: "", title: "", items: [] };
    const pages = [...book.pages];
    pages.splice(at + 1, 0, page);
    commit({ ...book, pages });
    setAt(at + 1);
    setEditing(true);
  }
  function removePage() {
    if (!window.confirm("刪掉這一頁？")) return;
    commit({ ...book, pages: book.pages.filter((_, i) => i !== at) });
    setAt(Math.min(at, last - 1));
    setEditing(false);
  }
  function download() {
    const url = URL.createObjectURL(new Blob([toMarkdown(book)], { type: "text/markdown" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${book.title || "lessons"}.md` });
    a.click();
    URL.revokeObjectURL(url);
  }

  const chapters = book.pages.map((p, n) => [p, n]).filter(([p]) => p.type === "list");
  const page = book.pages[at];

  return (
    <div
      className="l-book"
      onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (editing || touch.current === null) return;
        const dx = e.changedTouches[0].clientX - touch.current;
        if (Math.abs(dx) > 60) go(at + (dx < 0 ? 1 : -1));
        touch.current = null;
      }}
    >
      <header className="l-top">
        <button className="l-link" onClick={() => setToc(!toc)}>目錄</button>
        <span className="l-count">{at < 0 ? "" : `${String(at + 1).padStart(2, "0")} / ${book.pages.length}`}</span>
        {page && !editing ? <button className="l-link" onClick={() => setEditing(true)}>編輯</button> : <span />}
      </header>

      {toc && (
        <nav className="l-toc">
          <button onClick={() => { go(-1); setToc(false); }}>開頭</button>
          {chapters.map(([p, n]) => (
            <button key={n} onClick={() => { go(n); setToc(false); }}>
              <span>{p.title}</span><span className="l-soft">{n + 1}</span>
            </button>
          ))}
          <hr />
          <button onClick={download}>下載備份 (.md)</button>
          <button onClick={onReimport}>重新匯入</button>
          <button onClick={signOutUser}>登出</button>
        </nav>
      )}

      <main className="l-page">
        {at < 0 ? (
          <div className="l-cover">
            <h1>{book.title}</h1>
            <p>{book.author}</p>
            <p className="l-soft">{book.pages.length} 頁</p>
            <button className="l-btn" onClick={() => go(0)}>開始讀</button>
          </div>
        ) : editing ? (
          <Editor key={at} page={page} onSave={(p) => { replacePage(p); setEditing(false); }} onCancel={() => setEditing(false)} />
        ) : (
          <Page page={page} onChange={replacePage} />
        )}
      </main>

      {failed && <p className="l-error centred">儲存失敗，改動沒存到</p>}

      <footer className="l-nav">
        <button className="l-link" onClick={() => go(at - 1)} disabled={at < 0}>← 上一頁</button>
        {editing && page && (
          <span className="l-row">
            <button className="l-link" onClick={() => addPage("quote")}>＋句子</button>
            <button className="l-link" onClick={() => addPage("list")}>＋清單</button>
            <button className="l-link danger" onClick={removePage}>刪除這頁</button>
          </span>
        )}
        <button className="l-link" onClick={() => go(at + 1)} disabled={at >= last}>下一頁 →</button>
      </footer>
    </div>
  );
}

export default function LessonsApp() {
  const [user, setUser] = useState(undefined);
  const [book, setBook] = useState(undefined); // undefined: loading, null: none yet
  const [reimport, setReimport] = useState(false);

  useEffect(() => {
    document.body.classList.add("lessons-body");
    document.title = "Lessons";
    return () => document.body.classList.remove("lessons-body");
  }, []);
  useEffect(() => onAuthChange(setUser), []);
  useEffect(() => {
    if (user) getJSON("/api/lessons").then((d) => setBook(d ? d.book : null));
  }, [user]);

  if (user === undefined) return null;
  if (!user) {
    return (
      <main className="l-center">
        <h1>Lessons</h1>
        <button className="l-btn" onClick={() => signInWithGoogle()}>用 Google 登入</button>
      </main>
    );
  }
  if (book === undefined) return <main className="l-center l-soft">載入中…</main>;
  if (book === null || reimport) {
    return <Importer onBook={(b) => { setBook(b); setReimport(false); localStorage.removeItem(PLACE); }} />;
  }
  return <Reader book={book} setBook={setBook} onReimport={() => setReimport(true)} />;
}
