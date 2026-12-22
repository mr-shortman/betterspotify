/** Mini player (task 038): 56 px bar above the mobile tab bar, only with a current track. Tap or swipe up opens the full-screen player. */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Pause, Play } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { Cover } from "../tracks/Cover";
import { IconButton } from "../ui/Button";
import { ActiveDeviceLine } from "./ActiveDeviceLine";
import { currentTrack, usePlayer } from "./store";
import { swipeDirection } from "./swipe";
import { WaitingHint } from "./WaitingHint";

const SWIPE_THRESHOLD = 40;

const messages = defineMessages({
  en: {
    play: "Play",
    pause: "Pause",
  },
  de: {
    play: "Abspielen",
    pause: "Pause",
  },
});

interface MiniPlayerProps {
  onOpen: () => void;
}

export function MiniPlayer({ onOpen }: MiniPlayerProps) {
  const t = useT(messages);
  const track = usePlayer(currentTrack);
  const remote = usePlayer((state) => state.role === "remote");
  const isPlaying = usePlayer((state) => state.isPlaying);
  const positionMs = usePlayer((state) => state.positionMs);
  const durationMs = usePlayer((state) => state.durationMs);
  const play = usePlayer((state) => state.play);
  const pause = usePlayer((state) => state.pause);
  const [swiping, setSwiping] = useState(false);
  const swipeStartY = useRef<number | null>(null);

  useEffect(() => {
    if (!swiping) return;
    function onMove(event: PointerEvent) {
      if (swipeStartY.current === null) return;
      if (swipeDirection(swipeStartY.current, event.clientY, SWIPE_THRESHOLD) === "up") {
        swipeStartY.current = null;
        setSwiping(false);
        onOpen();
      }
    }
    function onEnd() {
      swipeStartY.current = null;
      setSwiping(false);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
  }, [swiping, onOpen]);

  if (!track) return null;

  const progress = durationMs > 0 ? Math.min(100, (positionMs / durationMs) * 100) : 0;

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button")) return;
    swipeStartY.current = event.clientY;
    setSwiping(true);
  }

  return (
    <div
      className="relative h-14 shrink-0 cursor-pointer touch-none border-t border-surface-hover bg-surface-raised md:hidden"
      onClick={onOpen}
      onPointerDown={handlePointerDown}
    >
      <div className="absolute inset-x-0 top-0 h-0.5 bg-surface-hover" aria-hidden="true">
        <div className="h-full bg-accent" style={{ width: `${progress}%` }} />
      </div>
      <div className="flex h-full items-center gap-3 px-4">
        <Cover
          youtubeId={track.youtube_id}
          hasCover={track.has_cover}
          size={120}
          className="h-10 w-10 shrink-0"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{track.title}</div>
          {!remote && <div className="truncate text-xs text-text-muted">{track.artist.name}</div>}
          <WaitingHint />
          <ActiveDeviceLine />
        </div>
        <IconButton
          label={isPlaying ? t("pause") : t("play")}
          size="md"
          onClick={(event) => {
            event.stopPropagation();
            if (isPlaying) pause();
            else play();
          }}
        >
          {isPlaying ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
        </IconButton>
      </div>
    </div>
  );
}