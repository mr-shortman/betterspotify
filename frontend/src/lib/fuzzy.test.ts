import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyScorer } from "./fuzzy";

interface Case {
  query: string;
  careful?: boolean;
  texts: (string | null)[];
  matches: boolean;
}

const cases = JSON.parse(readFileSync(resolve(process.cwd(), "../shared/search-cases.json"), "utf-8")) as Case[];

describe("fuzzyScorer", () => {
  it.each(cases)("$query in $texts: $matches", ({ query, careful, texts, matches }) => {
    expect(fuzzyScorer(query, careful)(...texts) !== null).toBe(matches);
  });
});

describe("fuzzyFilter", () => {
  it("keeps the order and leaves out hits that are much further away", () => {
    const texts = ["Bohemian Rhapsody Live Queen", "Bohemian Rhapsody Queen", "Yellow"];
    expect(fuzzyFilter(texts, "quen bohemian live rhapsody", (text) => [text])).toEqual([texts[0]]);
    expect(fuzzyFilter(texts, "xyzxyz", (text) => [text])).toEqual([]);
  });
});
