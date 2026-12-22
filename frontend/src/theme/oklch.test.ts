/** The promise of the color system (SPEC §6.5): text and buttons stay readable with every cover color. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { oklchToHex, oklchToLinear } from "./oklch";

const css = readFileSync("src/index.css", "utf8");

type Palette = Record<string, [lightness: number, chroma: number]>;

/** Reads `--color-name: oklch(L calc(C * var(--tint)) var(--hue))` out of one block of index.css. */
function palette(start: string): Palette {
  const from = css.indexOf(start);
  const block = css.slice(from, css.indexOf("\n}", from));
  const colors: Palette = {};
  for (const match of block.matchAll(/--color-([\w-]+): oklch\(([\d.]+) (?:calc\(([\d.]+) \* var\(--tint\)\)|0)/g)) {
    colors[match[1]!] = [Number(match[2]), Number(match[3] ?? 0)];
  }
  return colors;
}

function luminance([lightness, chroma]: [number, number], hue: number, tint: number): number {
  const [red, green, blue] = oklchToLinear(lightness, chroma * tint, hue);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const PAIRS = [
  ["text", "canvas"],
  ["text", "surface-hover"],
  ["text", "hero"],
  ["text-muted", "canvas"],
  ["text-muted", "surface"],
  ["text-muted", "surface-raised"],
  ["accent", "surface"],
  ["accent", "surface-raised"],
  ["on-accent", "accent"],
] as const;

describe("color system", () => {
  it.each([
    ["dark", "@theme {"],
    ["light", "html.light {"],
  ])("keeps a contrast of 4.5 for every hue in the %s theme", (_name, start) => {
    const colors = palette(start);
    for (const [front, back] of PAIRS) {
      for (let hue = 0; hue < 360; hue += 5) {
        for (const tint of [0, 0.5, 1]) {
          const value = contrast(luminance(colors[front]!, hue, tint), luminance(colors[back]!, hue, tint));
          expect(value, `${front} on ${back}, hue ${hue}, tint ${tint}`).toBeGreaterThan(4.5);
        }
      }
    }
  });

  it("converts to hex", () => {
    expect(oklchToHex(1, 0, 0)).toBe("#ffffff");
    expect(oklchToHex(0, 0, 0)).toBe("#000000");
    expect(oklchToHex(0.628, 0.2577, 29.23)).toMatch(/^#f[ef]0[0-3]0[0-3]$/);
  });
});
