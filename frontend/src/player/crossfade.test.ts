import { describe, expect, it } from "vitest";
import { crossfadeMs, fadeGains } from "./crossfade";

describe("crossfadeMs", () => {
  it("is the setting, but at most a third of the shorter track", () => {
    expect(crossfadeMs(12, 180_000, 200_000)).toBe(12_000);
    expect(crossfadeMs(12, 180_000, 30_000)).toBe(10_000);
    expect(crossfadeMs(12, 15_000, 200_000)).toBe(5000);
    expect(crossfadeMs(5, 180_000, null)).toBe(5000);
  });

  it("is off with 0 and before the setting is known", () => {
    expect(crossfadeMs(0, 180_000, 180_000)).toBe(0);
    expect(crossfadeMs(undefined as unknown as number, 180_000, 180_000)).toBe(0);
  });
});

describe("fadeGains", () => {
  it("goes from one track to the other with the same power", () => {
    expect(fadeGains(0)).toEqual({ outgoing: 1, incoming: 0 });
    expect(fadeGains(2).incoming).toBe(1);
    expect(fadeGains(2).outgoing).toBeCloseTo(0);
    for (const progress of [0.2, 0.5, 0.9]) {
      const { outgoing, incoming } = fadeGains(progress);
      expect(outgoing ** 2 + incoming ** 2).toBeCloseTo(1);
    }
  });
});
