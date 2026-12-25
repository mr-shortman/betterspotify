import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mergedOrder, withChange, withChanges, type Change } from "./changes";

interface Cases {
  waiting: { why: string; waiting: Change[]; change: Change; result: Change[] }[];
  answers: { why: string; changes: Change[]; path: string; answer: unknown; expected: unknown }[];
  orders: { why?: string; wanted: number[]; current: number[]; result: number[] }[];
}

/** The apps run the same cases, see `ChangesTest.kt` and `ChangesTests.swift`. */
const cases = JSON.parse(
  readFileSync(resolve(process.cwd(), "../shared/change-cases.json"), "utf-8"),
) as Cases;

describe("changes without a connection", () => {
  it.each(cases.waiting)("$why", ({ waiting, change, result }) => {
    expect(withChange(waiting, change)).toEqual(result);
  });

  it.each(cases.answers)("$why", ({ changes, path, answer, expected }) => {
    expect(withChanges(path, answer ?? undefined, changes) ?? null).toEqual(expected);
  });

  it.each(cases.orders)("order $wanted of $current", ({ wanted, current, result }) => {
    expect(mergedOrder(wanted, current)).toEqual(result);
  });
});
