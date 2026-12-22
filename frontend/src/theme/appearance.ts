/** Brightness and color of the app (SPEC §6.5). Every color in index.css follows from `--hue` and `--tint`. */
import { useEffect } from "react";
import type { AppColor, CoverColor, Me, Theme } from "../lib/types";
import { nativeApp } from "../native/app";
import { currentTrack, usePlayer } from "../player/store";
import { oklchToHex } from "./oklch";

export interface Tint {
  hue: number;
  tint: number;
}

export type FixedColor = Exclude<AppColor, "cover">;

export const FIXED_COLORS: Record<FixedColor, Tint> = {
  ocean: { hue: 232, tint: 1 },
  honey: { hue: 85, tint: 1 },
  coral: { hue: 28, tint: 1 },
  fir: { hue: 160, tint: 1 },
  lilac: { hue: 310, tint: 1 },
  graphite: { hue: 250, tint: 0.12 },
};

/** Colors of the app while nothing plays and for tracks without a cover. */
const FALLBACK = FIXED_COLORS.ocean;

export function tintFor(color: AppColor, cover: CoverColor | null | undefined): Tint {
  if (color !== "cover") return FIXED_COLORS[color];
  return cover ? { hue: cover.hue, tint: cover.saturation } : FALLBACK;
}

/** The nearest way around the color wheel, so that 350 to 10 does not fade through every other color. */
export function nearestHue(from: number, to: number): number {
  const step = ((((to - from) % 360) + 540) % 360) - 180;
  return from + step;
}

const LIGHT_QUERY = "(prefers-color-scheme: light)";

function systemIsLight(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(LIGHT_QUERY).matches;
}

export function isLight(theme: Theme): boolean {
  return theme === "system" ? systemIsLight() : theme === "light";
}

const THEME_KEY = "bs.theme";
const TINT_KEY = "bs.tint";

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable: only the first paint of the next start is affected
  }
}

let shownHue: number | null = null;
let shown: Tint = FALLBACK;

/** The browser's own bars take the color of the status bar strip, which is dark in both themes (SPEC §6.1). */
function updateThemeColor(): void {
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute("content", oklchToHex(0.17, 0.028 * shown.tint, shown.hue));
}

export function applyTheme(theme: Theme): void {
  const light = isLight(theme);
  document.documentElement.classList.toggle("light", light);
  document.documentElement.classList.toggle("dark", !light);
  nativeApp?.send({ type: "theme", light });
  remember(THEME_KEY, theme);
}

export function applyTint(next: Tint): void {
  shownHue = shownHue === null ? next.hue : nearestHue(shownHue, next.hue);
  shown = next;
  document.documentElement.style.setProperty("--hue", String(shownHue));
  document.documentElement.style.setProperty("--tint", String(next.tint));
  updateThemeColor();
  remember(TINT_KEY, `${next.hue} ${next.tint}`);
}

/** Before the first render: the look of the last visit, so that the login page and the start do not flash. */
export function restoreAppearance(): void {
  let theme: string | null = null;
  let tint: string | null = null;
  try {
    theme = localStorage.getItem(THEME_KEY);
    tint = localStorage.getItem(TINT_KEY);
  } catch {
    // storage unavailable: start with the defaults
  }
  applyTheme(theme === "dark" || theme === "light" ? theme : "system");
  const [hue, amount] = (tint ?? "").split(" ").map(Number);
  const valid = tint !== null && Number.isFinite(hue) && Number.isFinite(amount);
  applyTint(valid ? { hue: hue as number, tint: amount as number } : FALLBACK);
}

/** Keeps the look in step with the settings, the system and the current track. */
export function useAppearance(me: Me | null | undefined): void {
  const theme = me?.theme;
  const color = me?.color;
  const cover = usePlayer((state) => currentTrack(state)?.cover_color ?? null);

  useEffect(() => {
    if (theme === undefined) return;
    applyTheme(theme);
    if (theme !== "system" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(LIGHT_QUERY);
    const update = () => applyTheme("system");
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [theme]);

  useEffect(() => {
    if (color !== undefined) applyTint(tintFor(color, cover));
  }, [color, cover]);
}
