import { describe, expect, it, vi } from "vitest";

// speech.js talks to the API, which starts Firebase; these tests need neither.
vi.mock("./api", () => ({ authFetch: vi.fn() }));

const { audioExtension, captionFrom, rms, silenceStep } = await import("./speech");

describe("captionFrom", () => {
  it("joins what was heard so far, final and in-progress", () => {
    const results = [[{ transcript: "早餐吃了" }], [{ transcript: "一根香蕉" }]];
    expect(captionFrom(results)).toBe("早餐吃了一根香蕉");
  });

  it("is empty when nothing was heard", () => {
    expect(captionFrom(undefined)).toBe("");
    expect(captionFrom([[]])).toBe("");
  });
});

describe("audioExtension", () => {
  it("names the file after what the browser recorded", () => {
    expect(audioExtension("audio/mp4")).toBe("mp4");
    expect(audioExtension("audio/webm;codecs=opus")).toBe("webm");
  });
});

describe("silenceStep", () => {
  const quiet = 0.001;
  const loud = 0.2;

  it("never stops before the person has spoken", () => {
    let s = { spoke: false, quietSince: null };
    for (let t = 0; t < 5000; t += 100) s = silenceStep(s, quiet, t);
    expect(s.stop).toBe(false);
  });

  it("stops after 1.5 s of quiet that follows speech, not before", () => {
    let s = silenceStep({ spoke: false, quietSince: null }, loud, 0);
    s = silenceStep(s, quiet, 100);
    expect(silenceStep(s, quiet, 1500).stop).toBe(false);
    expect(silenceStep(s, quiet, 1600).stop).toBe(true);
  });

  it("speaking again resets the quiet clock", () => {
    let s = silenceStep({ spoke: true, quietSince: null }, quiet, 0);
    s = silenceStep(s, loud, 1200);
    s = silenceStep(s, quiet, 1300);
    expect(silenceStep(s, quiet, 2700).stop).toBe(false);
  });
});

describe("rms", () => {
  it("is zero for silence and grows with loudness", () => {
    expect(rms(new Float32Array(10))).toBe(0);
    expect(rms([0.5, -0.5])).toBeCloseTo(0.5);
  });
});
