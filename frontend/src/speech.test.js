import { describe, expect, it } from "vitest";
import { audioExtension, captionFrom } from "./speech";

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
