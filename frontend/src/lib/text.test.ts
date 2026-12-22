import { describe, expect, it } from "vitest";
import { filterByText, foldText, matchesFilter } from "./text";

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

describe("filterByText", () => {
  const albums = [
    ["Abbey Road", "The Beatles"],
    ["Live", "Queen"],
    ["Love", "The Beatles"],
  ];
  const titles = (filter: string) => filterByText(albums, filter, (album) => album).map(([title]) => title);

  it("finds the words of a filter in different fields", () => {
    expect(titles("beatles abbey")).toEqual(["Abbey Road"]);
  });

  it("allows typos only when nothing matches exactly", () => {
    expect(titles("love")).toEqual(["Love"]);
    expect(titles("beatels")).toEqual(["Abbey Road", "Love"]);
    expect(titles("xylophone")).toEqual([]);
  });

  it("keeps everything with an empty filter", () => {
    expect(titles("  ")).toHaveLength(3);
  });
});
