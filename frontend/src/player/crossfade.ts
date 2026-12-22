/** Crossfade (SPEC §5): the end of a track and the beginning of the next one sound at the same time. */
import { create } from "zustand";

export const MAX_CROSSFADE_S = 12;

/**
 * How long two tracks overlap. At most a third of the shorter one, so that short tracks are still heard. The Android app
 * does the same (`Crossfade.kt`).
 */
export function crossfadeMs(seconds: number, durationMs: number, nextDurationMs: number | null): number {
  if (!(seconds > 0)) return 0;
  const shorter = nextDurationMs ? Math.min(durationMs, nextDurationMs) : durationMs;
  return Math.min(seconds * 1000, shorter / 3);
}

/** Volume factors at `progress` (0 to 1). Equal power: the sum sounds equally loud all the time. */
export function fadeGains(progress: number): { outgoing: number; incoming: number } {
  const angle = (Math.min(1, Math.max(0, progress)) * Math.PI) / 2;
  return { outgoing: Math.cos(angle), incoming: Math.sin(angle) };
}

interface CrossfadeSettings {
  /** 0 is off. */
  seconds: number;
  setSeconds: (seconds: number) => void;
}

/** The `me.crossfade_s` setting (SPEC appendix B "Me") for the engines. Off until the setting loads. */
export const useCrossfade = create<CrossfadeSettings>()((set) => ({
  seconds: 0,
  setSeconds: (seconds) => set({ seconds }),
}));
