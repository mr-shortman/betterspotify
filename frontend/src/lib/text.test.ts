import { describe, expect, it } from "vitest";
import { foldText, matchesFilter } from "./text";

describe("foldText", () => {
  it("lowercases and strips accents", () => {
    expect(foldText("Beyoncé")).toBe("beyonce");
    expect(foldText("ÜBER Müller")).toBe("uber muller");
  });
});

describe("matchesFilter", () => {
  it("matches a prefix without accents", () => {
    expect(matchesFilter("beyo", "Beyoncé")).toBe(true);
  });

  it("matches everything with an empty filter", () => {
    expect(matchesFilter("", "x")).toBe(true);
    expect(matchesFilter("   ", "x")).toBe(true);
  });

  it("does not match when no field contains the filter", () => {
    expect(matchesFilter("zz", "a", null)).toBe(false);
    expect(matchesFilter("zz", undefined, "")).toBe(false);
  });

  it("matches any of several fields", () => {
    expect(matchesFilter("da", null, "Daft Punk", null)).toBe(true);
    expect(matchesFilter("punk", "Random Access Memories")).toBe(false);
  });
});