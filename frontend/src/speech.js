import { useRef, useState } from "react";
import { authFetch } from "./api";

// File extension for a recording's MIME type. Browsers disagree on what they
// record: Chrome produces "audio/webm;codecs=opus", iOS Safari "audio/mp4".
export function audioExtension(mimeType) {
  const type = (mimeType || "").toLowerCase();
  if (type.includes("mp4") || type.includes("m4a")) return "mp4";
  if (type.includes("ogg")) return "ogg";
  if (type.includes("wav")) return "wav";
  if (type.includes("mpeg")) return "mp3";
  return "webm";
}

// Roughly how much text to synthesise at once. Small enough that the first
// chunk comes back in about a second, large enough not to chop her delivery
// into breathless fragments.
const SPEECH_CHUNK_CHARS = 220;

// Split a reply into speakable chunks, breaking on sentence ends so each one
// sounds like a finished thought rather than a cut-off line.
export function splitForSpeech(text) {
  const plain = (text || "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/[*_`#>]/g, "")
    .replace(/\n{2,}/g, "\n");
  const sentences = plain.match(/[^.!?\n]+[.!?]*\n?/g) || [];
  const chunks = [];
  let current = "";
  for (const s of sentences) {
    if (current && (current + s).length > SPEECH_CHUNK_CHARS) {
      chunks.push(current.trim());
      current = "";
    }
    current += s;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

// A tiny silent clip used to "unlock" the audio element inside a tap, so the
// browser (iOS Safari, Chrome) lets the reply — fetched a moment later — play.
const SILENT =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=";

// Reading a reply aloud.
//
// Synthesis cost is wildly superlinear: one sentence comes back in ~0.6s, a
// whole reply takes ~11s. So we ask for it a chunk at a time and start playing
// the first while the next is still being made. Speaking a chunk takes about
// ten times longer than making one, so after the first there is always another
// ready and the seams stay inaudible.
//
// "Which reply is active" lives in a ref, not state: two quick taps land in the
// same render, so a state check would still read null on the second and start a
// rival playback on top of the first.
export function useSpeech() {
  const audioRef = useRef(null);
  const [speakingIdx, setSpeakingIdx] = useState(null);
  const [loadingIdx, setLoadingIdx] = useState(null);
  const cache = useRef(new Map());
  const abortRef = useRef(null);
  const activeRef = useRef(null);
  const endRef = useRef(null);

  function stop() {
    activeRef.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
    const a = audioRef.current;
    if (a) {
      a.onended = null;
      a.onerror = null;
      a.pause();
    }
    endRef.current?.();
    endRef.current = null;
    setSpeakingIdx(null);
    setLoadingIdx(null);
  }

  async function fetchSpeech(chunk, signal) {
    const cached = cache.current.get(chunk);
    if (cached) return cached;
    const res = await authFetch("/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: chunk }),
      signal,
    });
    if (!res.ok) throw new Error("speech failed");
    const url = URL.createObjectURL(await res.blob());
    cache.current.set(chunk, url);
    return url;
  }

  // Same, but tolerates being abandoned: a prefetch nobody ends up awaiting
  // would otherwise surface as an unhandled rejection.
  function prefetch(chunk, signal) {
    const p = fetchSpeech(chunk, signal);
    p.catch(() => {});
    return p;
  }

  // Play one chunk; resolves when it ends, fails, or playback is stopped, so
  // the queue can never hang waiting on audio that will never finish.
  function playOne(a, url) {
    return new Promise((resolve) => {
      endRef.current = resolve;
      a.onended = resolve;
      a.onerror = resolve;
      a.src = url;
      a.play().catch(resolve);
    });
  }

  async function play(text, idx) {
    const a = audioRef.current || (audioRef.current = new Audio());

    if (activeRef.current === idx) return stop(); // same tap again means stop
    stop(); // switching replies: abandon whatever was going
    activeRef.current = idx; // claimed synchronously, before any await

    // Unlock playback NOW, synchronously inside the tap — browsers block a
    // play() called later (after the await), which is why sound goes missing.
    try {
      a.src = SILENT;
      a.play().catch(() => {});
    } catch {
      /* ignore */
    }

    const chunks = splitForSpeech(text);
    if (!chunks.length) return stop();

    const controller = new AbortController();
    abortRef.current = controller;
    setLoadingIdx(idx);

    let pending = prefetch(chunks[0], controller.signal);
    try {
      for (let i = 0; i < chunks.length; i++) {
        const url = await pending;
        if (activeRef.current !== idx) return; // stopped while we waited
        pending =
          i + 1 < chunks.length ? prefetch(chunks[i + 1], controller.signal) : null;
        if (i === 0) {
          setLoadingIdx(null);
          setSpeakingIdx(idx);
        }
        await playOne(a, url);
        if (activeRef.current !== idx) return;
      }
    } catch {
      /* aborted by another tap, or speech failed — the text is still there */
    }
    if (activeRef.current === idx) stop();
  }

  return { play, stop, speakingIdx, loadingIdx };
}

// Loudness of one buffer of samples (0..1, root mean square).
export function rms(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (const v of samples) sum += v * v;
  return Math.sqrt(sum / samples.length);
}

// Silence watcher state, advanced one reading at a time: it arms once the
// person has started speaking, and fires after `silenceMs` of quiet.
export function silenceStep(state, level, now, { threshold = 0.02, silenceMs = 1500 } = {}) {
  if (level >= threshold) return { spoke: true, quietSince: null, stop: false };
  if (!state.spoke) return { ...state, stop: false };
  const quietSince = state.quietSince ?? now;
  return { spoke: true, quietSince, stop: now - quietSince >= silenceMs };
}

// Recording from the microphone. onClip receives the finished blob.
// With `stopAfterSilence` (ms), recording ends by itself once the person
// has spoken and then gone quiet that long — no second tap needed.
export function useRecorder(onClip, { stopAfterSilence = 0 } = {}) {
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const watchRef = useRef(null);
  const [recording, setRecording] = useState(false);

  function watchForSilence(stream, rec) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let state = { spoke: false, quietSince: null };
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      state = silenceStep(state, rms(buf), performance.now(), { silenceMs: stopAfterSilence });
      if (state.stop && rec.state === "recording") rec.stop();
    }, 100);
    watchRef.current = () => {
      clearInterval(timer);
      ctx.close().catch(() => {});
    };
  }

  async function toggle() {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const rec = new MediaRecorder(stream);
    chunksRef.current = [];
    rec.ondataavailable = (e) => chunksRef.current.push(e.data);
    rec.onstop = () => {
      watchRef.current?.();
      watchRef.current = null;
      stream.getTracks().forEach((t) => t.stop()); // release the mic
      setRecording(false);
      // Ask the recorder what it actually produced rather than assuming: Chrome
      // gives webm, iOS Safari gives mp4, and mislabelling it means the
      // transcriber can't read the file at all.
      onClip(new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" }));
    };
    recorderRef.current = rec;
    rec.start();
    setRecording(true);
    if (stopAfterSilence) watchForSilence(stream, rec);
  }

  return { recording, toggle };
}

// Send a clip to be transcribed. Returns the text, or "" if nothing came back.
export async function transcribe(blob) {
  const form = new FormData();
  // The name carries the format — the transcriber reads the extension to know
  // how to decode the bytes.
  form.append("audio", blob, `clip.${audioExtension(blob.type)}`);
  const res = await authFetch("/transcribe", { method: "POST", body: form });
  if (!res.ok) throw new Error("transcription failed");
  return ((await res.json()).text || "").trim();
}

// Everything heard so far, final and in-progress, as one line.
export function captionFrom(results) {
  return Array.from(results || [], (r) => r[0]?.transcript || "").join("");
}

// Live captions while recording: the browser's own speech recognition, shown
// as words arrive. Only a preview — the recording still goes to the
// transcriber, whose text is what lands in the box. Where the browser has no
// recognition, `supported` is false and nothing is shown.
export function useLiveCaption(lang = "zh-TW") {
  const recRef = useRef(null);
  const latestRef = useRef(""); // for callbacks made before the words came in
  const [caption, setCaptionState] = useState("");
  const setCaption = (text) => {
    latestRef.current = text;
    setCaptionState(text);
  };
  const Recognition = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);

  function start() {
    if (!Recognition || recRef.current) return;
    const rec = new Recognition();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => setCaption(captionFrom(e.results));
    rec.onerror = () => {}; // a preview failing is not worth a message
    rec.onend = () => {
      recRef.current = null;
    };
    recRef.current = rec;
    setCaption("");
    try {
      rec.start();
    } catch {
      recRef.current = null;
    }
  }

  // Stops listening but keeps the words up, so they stay on screen while
  // the transcriber works; clear() takes them down.
  function stop() {
    recRef.current?.stop();
    recRef.current = null;
  }

  return { caption, latest: () => latestRef.current, start, stop, clear: () => setCaption(""), supported: Boolean(Recognition) };
}
