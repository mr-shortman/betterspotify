/** Volume normalization (SPEC §5): louder tracks are turned down, quieter ones are not boosted. */
import { create } from "zustand";

/** `volume × 10^(min(gainDb, 0) / 20)` when enabled, the raw volume otherwise (SPEC §5). */
export function effectiveVolume(volume: number, gainDb: number | null, enabled: boolean): number {
  if (!enabled) return volume;
  return volume * 10 ** (Math.min(gainDb ?? 0, 0) / 20);
}

interface NormalizationSettings {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

/**
 * The `me.normalize_volume` setting (SPEC appendix B "Me"), kept in a store so the engine can
 * re-apply `audio.volume` when the setting changes. Off until the setting loads.
 */
export const useNormalization = create<NormalizationSettings>()((set) => ({
  enabled: false,
  setEnabled: (enabled) => set({ enabled }),
}));