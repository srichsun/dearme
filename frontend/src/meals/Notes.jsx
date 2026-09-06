import { useEffect, useState } from "react";
import { authFetch, getJSON, postJSON } from "../api";
import { MicIcon, StopIcon } from "../icons";
import { transcribe, useRecorder } from "../speech";
import { localDate } from "./flow";
import { useLang } from "./i18n";

// Reflections: what you noticed about your energy — food, training, sleep,
// mood — in your own words. Spoken or typed, the words land in the box first:
// transcription mis-hears, and these lines are the raw material for patterns
// later, so they get a look before saving.
const KINDS = [
  ["reflect", "kindReflect"],
  ["sad", "kindSad"],
  ["grateful", "kindGrateful"],
];

export default function Notes() {
  const { t } = useLang();
  const [notes, setNotes] = useState(null);
  const [kind, setKind] = useState("reflect"); // the book a new line goes into
  const [showing, setShowing] = useState("all"); // which book is listed
  const [draft, setDraft] = useState("");
  const [listening, setListening] = useState(false);
  const [confirming, setConfirming] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState(null); // "kept" | "failed" | null

  useEffect(() => {
    getJSON("/api/meals/notes").then((d) => setNotes(d?.notes || []));
  }, []);

  const recorder = useRecorder(async (blob) => {
    setListening(true);
    try {
      const text = await transcribe(blob);
      if (text) setDraft((prev) => (prev ? `${prev} ${text}` : text));
    } catch {
      /* nothing came back — the box is still there to type into */
    } finally {
      setListening(false);
    }
  });

  // Say what happened. A save that fails quietly, with the words gone or
  // still there, reads as "it broke" — even when it actually went through.
  async function keep() {
    const text = draft.trim();
    if (!text || saving) return;
    setSaving(true);
    setSaveNote(null);
    const { ok, data } = await postJSON("/api/meals/notes", { text, kind });
    setSaving(false);
    if (!ok) {
      setSaveNote("failed");
      return;
    }
    setDraft("");
    setNotes((prev) => [data, ...(prev || [])]);
    setSaveNote("kept");
    setTimeout(() => setSaveNote((s) => (s === "kept" ? null : s)), 2500);
  }

  async function remove(id) {
    setConfirming(null);
    const previous = notes;
    setNotes((rows) => rows.filter((n) => n.id !== id));
    const res = await authFetch(`/api/meals/notes/${id}`, { method: "DELETE" });
    if (!res.ok) setNotes(previous);
  }

  return (
    <section className="screen">
      <div className="panel">
        <h2 className="display">{t("reflectTitle")}</h2>
        <p className="note">{t("reflectLede")}</p>
        <p className="qnum" style={{ margin: "0.2rem 0 0.3rem" }}>{t("whichBook")}</p>
        <div className="chips books">
          {KINDS.map(([code, label]) => (
            <button type="button" key={code} className={"chip " + code + (kind === code ? " on" : "")} onClick={() => setKind(code)}>
              {t(label)}
            </button>
          ))}
        </div>
        <div className="writer">
          <textarea
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={kind === "sad" ? t("sadPh") : kind === "grateful" ? t("gratefulPh") : t("reflectPh")}
          />
          <button
            type="button"
            className={"mic" + (recorder.recording ? " on" : "")}
            onClick={recorder.toggle}
            aria-label={recorder.recording ? t("stop") : t("speak")}
          >
            {recorder.recording ? <StopIcon /> : <MicIcon />}
          </button>
        </div>
        {listening && <p className="hint">{t("listening")}</p>}
        {saveNote === "failed" && <p className="qerror">{t("keepFailed")}</p>}
        {saveNote === "kept" && <p className="hint alldone">{t("kept")}</p>}
        <button type="button" className="primary wide" onClick={keep} disabled={!draft.trim() || saving}>
          {saving ? t("keeping") : t("keep")}
        </button>
      </div>

      <div className="viewswitch">
        {[["all", "kindAll"], ...KINDS].map(([code, label]) => (
          <button type="button" key={code} className={showing === code ? "on" : ""} onClick={() => setShowing(code)}>
            {t(label)}
          </button>
        ))}
      </div>
      {notes === null ? (
        <p className="hint centred">{t("loading")}</p>
      ) : notes.filter((n) => showing === "all" || n.kind === showing).length === 0 ? (
        <p className="hint centred">{t("noReflect")}</p>
      ) : (
        <ul className="meallist">
          {notes.filter((n) => showing === "all" || n.kind === showing).map((n) => (
            <li className={"panel notecard " + (n.kind || "reflect")} key={n.id}>
              <p className="notetext">{n.text}</p>
              <div className="cardactions">
                <span className={"tag book " + (n.kind || "reflect")}>{t(KINDS.find(([c]) => c === (n.kind || "reflect"))[1])}</span>
                <span className="notedate">{localDate(n.created_at)}</span>
                {confirming === n.id ? (
                  <>
                    <button type="button" className="danger" onClick={() => remove(n.id)}>
                      {t("confirmDel")}
                    </button>
                    <button type="button" className="ghost" onClick={() => setConfirming(null)}>
                      {t("cancel")}
                    </button>
                  </>
                ) : (
                  <button type="button" className="ghost" onClick={() => setConfirming(n.id)}>
                    {t("del")}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
