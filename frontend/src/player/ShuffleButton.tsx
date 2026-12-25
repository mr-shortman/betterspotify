/** Parts of the shuffle button in the player and next to "Play" of a list. */
import { Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessages, useT } from "../i18n";
import type { ContextType } from "../lib/types";
import { nextShuffle, shuffleMode, type ShuffleMode } from "./queue";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: { on: "Shuffle", smart: "Smart Shuffle" },
  de: { on: "Zufallswiedergabe", smart: "Smart Shuffle" },
});

/** The mode as a list of this type shows it, its name, and what a press does. */
export function useShuffle(contextType: ContextType | null): {
  mode: ShuffleMode;
  label: string;
  press: () => void;
} {
  const t = useT(messages);
  const shuffle = usePlayer((state) => state.shuffle);
  const smartShuffle = usePlayer((state) => state.smartShuffle);
  const setShuffle = usePlayer((state) => state.setShuffle);
  const mode = shuffleMode({ shuffle, smartShuffle }, contextType);
  return {
    mode,
    label: mode === "smart" ? t("smart") : t("on"),
    press: () => setShuffle(nextShuffle(mode, contextType)),
  };
}

/** Small mark at the edge of a round button: "repeat one", or the smart shuffle. */
export function ButtonBadge({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute -top-1 -right-1 grid size-4.5 place-items-center rounded-full bg-text text-xs leading-none font-bold text-canvas"
    >
      {children}
    </span>
  );
}

export function SmartMark() {
  return <Sparkles size={12} fill="currentColor" />;
}
