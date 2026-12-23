/** A switch for the crossfade and its length in seconds: for the own music in the settings, for a party in its panel. */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { defineMessages, useT } from "../i18n";
import { MAX_CROSSFADE_S } from "./crossfade";

const messages = defineMessages({
  en: { crossfade: "Crossfade songs", length: "Length of the crossfade", seconds: "{count} s" },
  de: { crossfade: "Titel überblenden", length: "Dauer der Überblendung", seconds: "{count} s" },
});

const DEFAULT_S = 5;

interface CrossfadeControlProps {
  hint: string;
  /** 0 is off. */
  seconds: number;
  onChange: (seconds: number) => void;
}

export function CrossfadeControl({ hint, seconds: saved, onChange }: CrossfadeControlProps) {
  const t = useT(messages);
  const [dragged, setDragged] = useState<number | null>(null);
  const seconds = dragged ?? saved;
  const on = saved > 0;

  const slider = useRef<HTMLInputElement>(null);
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  }, [onChange]);
  useEffect(() => {
    const element = slider.current;
    if (!element) return;
    // React's onChange is the native "input" event; the native "change" event comes on release.
    function onRelease() {
      setDragged(null);
      if (element) change.current(Number(element.value));
    }
    element.addEventListener("change", onRelease);
    return () => element.removeEventListener("change", onRelease);
  }, [on]);

  const fill = { "--fill": `${((seconds - 1) / (MAX_CROSSFADE_S - 1)) * 100}%` } as CSSProperties;
  return (
    <>
      <label className="flex items-center justify-between gap-6">
        <span>
          <span className="block font-semibold">{t("crossfade")}</span>
          <span className="mt-0.5 block text-sm text-text-muted">{hint}</span>
        </span>
        <input
          type="checkbox"
          className="switch"
          checked={on}
          onChange={(event) => onChange(event.target.checked ? DEFAULT_S : 0)}
        />
      </label>
      {on && (
        <div className="flex items-center gap-4">
          <input
            ref={slider}
            type="range"
            aria-label={t("length")}
            aria-valuetext={t("seconds", { count: seconds })}
            min={1}
            max={MAX_CROSSFADE_S}
            step={1}
            value={seconds}
            onInput={(event) => setDragged(Number(event.currentTarget.value))}
            onChange={() => {}}
            style={fill}
            className="slider flex-1"
          />
          <span aria-hidden="true" className="w-10 text-right text-sm text-text-muted tabular-nums">
            {t("seconds", { count: seconds })}
          </span>
        </div>
      )}
    </>
  );
}
