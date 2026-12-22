/** Start and end of a cut as two text fields; empty means the beginning and the end of the audio. */
import { defineMessages, useT } from "../i18n";
import { formatDuration, parseTime } from "../lib/format";
import type { CutTimes } from "../lib/types";

const messages = defineMessages({
  en: {
    start: "Start",
    end: "End",
    invalid: "Times look like 1:23, with the end at least one second after the start.",
  },
  de: {
    start: "Anfang",
    end: "Ende",
    invalid: "Zeiten sehen aus wie 1:23, das Ende mindestens eine Sekunde nach dem Anfang.",
  },
});

export interface CutText {
  start: string;
  end: string;
}

export const NO_CUT: CutText = { start: "", end: "" };

/** The times of the fields, null when they are not usable. */
export function readCut({ start, end }: CutText, durationMs: number | null): CutTimes | null {
  const startMs = start.trim() === "" ? 0 : parseTime(start);
  const endMs = end.trim() === "" ? null : parseTime(end);
  if (startMs === null || (end.trim() !== "" && endMs === null)) return null;
  // Durations are rounded to seconds, so an end just behind it still means the end.
  const last = endMs ?? durationMs;
  if (last !== null && last - startMs < 1000) return null;
  return { start_ms: startMs, end_ms: endMs };
}

export function isWhole(cut: CutTimes): boolean {
  return cut.start_ms === 0 && cut.end_ms === null;
}

interface CutFieldsProps {
  value: CutText;
  onChange: (value: CutText) => void;
  durationMs: number | null;
}

export function CutFields({ value, onChange, durationMs }: CutFieldsProps) {
  const t = useT(messages);
  const valid = readCut(value, durationMs) !== null;
  return (
    <div>
      <div className="grid grid-cols-2 gap-3">
        {(["start", "end"] as const).map((name) => (
          <label key={name} className="block text-sm">
            <span className="text-text-muted">{t(name)}</span>
            <input
              className="field mt-1.5 tabular-nums"
              autoComplete="off"
              placeholder={name === "start" ? "0:00" : durationMs === null ? "" : formatDuration(durationMs / 1000)}
              value={value[name]}
              aria-invalid={!valid}
              onChange={(event) => onChange({ ...value, [name]: event.target.value })}
            />
          </label>
        ))}
      </div>
      {!valid && <p className="mt-1.5 text-sm text-danger">{t("invalid")}</p>}
    </div>
  );
}
