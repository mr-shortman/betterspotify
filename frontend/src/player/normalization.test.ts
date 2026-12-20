import { describe, expect, it } from "vitest";
import { effectiveVolume } from "./normalization";

describe("effectiveVolume", () => {
  it("turns louder tracks down when normalization is on", () => {
    expect(effectiveVolume(1, -6, true)).toBeCloseTo(0.501, 3);
  });

  it("does not boost quieter tracks", () => {
    expect(effectiveVolume(0.5, 3, true)).toBe(0.5);
  });

  it("returns the raw volume when normalization is off", () => {
    expect(effectiveVolume(1, -6, false)).toBe(1);
  });

  it("treats a missing gain as neutral", () => {
    expect(effectiveVolume(0.7, null, true)).toBe(0.7);
  });
});