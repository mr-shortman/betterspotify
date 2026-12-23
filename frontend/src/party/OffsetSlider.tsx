/** How much earlier this device plays, because it is heard too late. */
import { Minus, Plus } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { fill } from "../player/sliders";
import { IconButton } from "../ui/Button";
import { MAX_OFFSET_MS, partySync, useParty } from "./sync";

const messages = defineMessages({
  en: { offset: "Sound delay of this device", less: "5 ms less", more: "5 ms more" },
  de: { offset: "Tonverzögerung dieses Geräts", less: "5 ms weniger", more: "5 ms mehr" },
});

const STEP_MS = 5;

export function OffsetSlider() {
  const t = useT(messages);
  const offsetMs = useParty((state) => state.offsetMs);
  const step = (by: number) =>
    partySync.setOffset(Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, offsetMs + by)));
  return (
    <div>
      <div className="flex justify-between gap-3 text-sm" aria-hidden="true">
        <span>{t("offset")}</span>
        <span className="tabular-nums">{offsetMs} ms</span>
      </div>
      <div className="flex items-center gap-1">
        <IconButton label={t("less")} size="sm" className="-ml-2" onClick={() => step(-STEP_MS)}>
          <Minus size={16} aria-hidden="true" />
        </IconButton>
        <input
          type="range"
          aria-label={t("offset")}
          aria-valuetext={`${offsetMs} ms`}
          min={-MAX_OFFSET_MS}
          max={MAX_OFFSET_MS}
          step={STEP_MS}
          value={offsetMs}
          style={fill((offsetMs + MAX_OFFSET_MS) / (2 * MAX_OFFSET_MS))}
          className="slider w-full"
          onChange={(event) => partySync.setOffset(Number(event.target.value))}
        />
        <IconButton label={t("more")} size="sm" className="-mr-2" onClick={() => step(STEP_MS)}>
          <Plus size={16} aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}
