/** Transport buttons and the seek line, shared by the player bar and the full-screen player. */
import { useState } from "react";
import { Pause, Play, Repeat, Shuffle, SkipBack, SkipForward, type LucideIcon } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { formatDuration } from "../lib/format";
import { IconButton } from "../ui/Button";
import { SeekSlider } from "./sliders";
import { currentTrack, usePlayer } from "./store";

const messages = defineMessages({
  en: {
    previous: "Previous track",
    next: "Next track",
    play: "Play",
    pause: "Pause",
    seek: "Seek",
    shuffle: "Shuffle",
    repeat: "Repeat",
    repeatAll: "Repeat all",
    repeatOne: "Repeat one",
  },
  de: {
    previous: "Vorheriger Titel",
    next: "Nächster Titel",
    play: "Abspielen",
    pause: "Pause",
    seek: "Spulen",
    shuffle: "Zufallswiedergabe",
    repeat: "Wiederholung",
    repeatAll: "Alle wiederholen",
    repeatOne: "Aktuellen Titel wiederholen",
  },
});

export function PlayPauseButton({ large = false, plain = false }: { large?: boolean; plain?: boolean }) {
  const t = useT(messages);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const disabled = usePlayer((state) => currentTrack(state) === null);
  const play = usePlayer((state) => state.play);
  const pause = usePlayer((state) => state.pause);
  const Icon = isPlaying ? Pause : Play;
  return (
    <IconButton
      label={isPlaying ? t("pause") : t("play")}
      variant={plain ? "ghost" : "primary"}
      size={plain ? "md" : "lg"}
      className={large ? "size-19! bg-text! text-canvas!" : plain ? "hover:bg-transparent!" : ""}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        if (isPlaying) pause();
        else play();
      }}
    >
      <Icon size={large ? 30 : 22} fill="currentColor" aria-hidden="true" />
    </IconButton>
  );
}

interface ModeButtonProps {
  label: string;
  icon: LucideIcon;
  active: boolean;
  /** Small mark at the edge of the circle. */
  badge?: string | undefined;
  large: boolean;
  disabled: boolean;
  onClick: () => void;
}

/** Shuffle or repeat. An active mode fills a circle: with gray covers the accent color alone looks like the text color. */
function ModeButton({ label, icon: Icon, active, badge, large, disabled, onClick }: ModeButtonProps) {
  return (
    <IconButton
      label={label}
      aria-pressed={active}
      // The bar is narrow in small windows; shuffle and repeat are also in the full-screen player.
      className={large ? "" : "max-lg:hidden"}
      onClick={onClick}
      disabled={disabled}
    >
      <span
        className={`relative grid place-items-center rounded-full transition-colors ${large ? "size-11" : "size-9"} ${
          active ? "bg-accent text-on-accent" : ""
        }`}
      >
        <Icon size={large ? 22 : 18} aria-hidden="true" />
        {badge !== undefined && (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 grid size-4.5 place-items-center rounded-full bg-text text-xs leading-none font-bold text-canvas"
          >
            {badge}
          </span>
        )}
      </span>
    </IconButton>
  );
}

export function TransportControls({ large = false }: { large?: boolean }) {
  const t = useT(messages);
  const disabled = usePlayer((state) => currentTrack(state) === null);
  const shuffle = usePlayer((state) => state.shuffle);
  const repeat = usePlayer((state) => state.repeat);
  const next = usePlayer((state) => state.next);
  const previous = usePlayer((state) => state.previous);
  // A shared queue is neither shuffled nor repeated.
  const party = usePlayer((state) => state.role === "party");
  const toggleShuffle = usePlayer((state) => state.toggleShuffle);
  const cycleRepeat = usePlayer((state) => state.cycleRepeat);
  const size = large ? 24 : 20;
  return (
    <>
      {!party && (
        <ModeButton
          label={t("shuffle")}
          icon={Shuffle}
          active={shuffle}
          large={large}
          onClick={toggleShuffle}
          disabled={disabled}
        />
      )}
      <IconButton label={t("previous")} onClick={previous} disabled={disabled}>
        <SkipBack size={size} fill="currentColor" aria-hidden="true" />
      </IconButton>
      <PlayPauseButton large={large} />
      <IconButton label={t("next")} onClick={next} disabled={disabled}>
        <SkipForward size={size} fill="currentColor" aria-hidden="true" />
      </IconButton>
      {!party && (
        <ModeButton
          label={repeat === "one" ? t("repeatOne") : repeat === "all" ? t("repeatAll") : t("repeat")}
          icon={Repeat}
          active={repeat !== "off"}
          badge={repeat === "one" ? "1" : undefined}
          large={large}
          onClick={cycleRepeat}
          disabled={disabled}
        />
      )}
    </>
  );
}

export function SeekLine() {
  const t = useT(messages);
  const disabled = usePlayer((state) => currentTrack(state) === null);
  const positionMs = usePlayer((state) => state.positionMs);
  const durationMs = usePlayer((state) => state.durationMs);
  const [previewMs, setPreviewMs] = useState<number | null>(null);
  return (
    <div className="flex w-full min-w-0 items-center gap-3 text-xs tabular-nums">
      <span className="min-w-7">{formatDuration(Math.floor((previewMs ?? positionMs) / 1000))}</span>
      <SeekSlider label={t("seek")} disabled={disabled} onPreview={setPreviewMs} />
      <span className="min-w-7">{formatDuration(durationMs > 0 ? Math.round(durationMs / 1000) : null)}</span>
    </div>
  );
}
