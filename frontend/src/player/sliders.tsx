/** Seek and volume sliders of all players; they act on the active device. */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { supportsVolume } from "../lib/device";
import { clientId } from "../lib/clientId";
import { partySync } from "../party/sync";
import { playerSync } from "./session";
import { usePlayer } from "./store";

/** Colors the played part of the track, see `.slider` in index.css. */
export function fill(share: number): CSSProperties {
  return { "--fill": `${Math.min(1, Math.max(0, share)) * 100}%` } as CSSProperties;
}

interface SeekSliderProps {
  label: string;
  disabled?: boolean;
  /** The position under the thumb while it is dragged, otherwise null. */
  onPreview?: (ms: number | null) => void;
}

/** Follows the thumb while it is dragged and seeks once when it is released. */
export function SeekSlider({ label, disabled = false, onPreview }: SeekSliderProps) {
  const positionMs = usePlayer((state) => state.positionMs);
  const durationMs = usePlayer((state) => state.durationMs);
  const [dragged, setDragged] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const onPreviewRef = useRef(onPreview);
  onPreviewRef.current = onPreview;

  useEffect(() => {
    const element = input.current;
    if (!element) return;
    // React's onChange is the native "input" event; the native "change" event comes on release.
    function onRelease() {
      if (!element) return;
      const value = Number(element.value);
      setDragged(null);
      onPreviewRef.current?.(null);
      usePlayer.getState().seek(value);
    }
    element.addEventListener("change", onRelease);
    return () => element.removeEventListener("change", onRelease);
  }, []);

  const maxMs = Math.max(durationMs, positionMs, 1);
  return (
    <input
      ref={input}
      type="range"
      aria-label={label}
      min={0}
      max={maxMs}
      value={Math.min(dragged ?? positionMs, maxMs)}
      onInput={(event) => {
        const value = Number(event.currentTarget.value);
        setDragged(value);
        onPreview?.(value);
      }}
      onChange={() => {}}
      disabled={disabled}
      style={fill(Math.min(dragged ?? positionMs, maxMs) / maxMs)}
      className="slider w-full"
    />
  );
}

/** Volume of the active device, or of this one when none is active; null when it cannot be set. */
export function useTargetVolume(): number | null {
  return usePlayer((state) => {
    if (state.role === "remote") return state.target?.volume ?? null;
    // In a party every speaker has its own slider in the panel.
    if (state.role === "party" && !state.speaking) return null;
    return supportsVolume() ? state.volume : null;
  });
}

/** Set the volume that `useTargetVolume` shows. */
export function setTargetVolume(volume: number): void {
  if (usePlayer.getState().role === "party") partySync.setVolume({ kind: "client", id: clientId }, volume);
  else playerSync.setVolume(volume);
}

interface VolumeSliderProps {
  label: string;
  disabled?: boolean;
  className?: string;
}

export function VolumeSlider({ label, disabled = false, className = "" }: VolumeSliderProps) {
  const volume = useTargetVolume();
  return (
    <input
      type="range"
      aria-label={label}
      min={0}
      max={1}
      step={0.01}
      value={volume ?? 1}
      onChange={(event) => setTargetVolume(Number(event.target.value))}
      disabled={disabled || volume === null}
      style={fill(volume ?? 1)}
      className={`slider ${className}`}
    />
  );
}
