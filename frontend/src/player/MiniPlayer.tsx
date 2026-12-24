/** Mini player of phones: floats above the tab bar, only with a current track. Tap or swipe up opens the full-screen
 * player, a swipe to the side changes the track, a tap on the artist opens the artist page. */
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ArtistLink } from "../artists/ArtistLink";
import { defineMessages, useT } from "../i18n";
import { Cover } from "../tracks/Cover";
import { coverId } from "../tracks/coverId";
import { PlayPauseButton } from "./Controls";
import { usePanels } from "./panelStore";
import { currentTrack, usePlayer } from "./store";
import { swipeDirection } from "./swipe";
import { TrackStrip, useTrackSwipe } from "./TrackSwipe";
import { WaitingHint } from "./WaitingHint";

const SWIPE_THRESHOLD = 40;

const messages = defineMessages({
  en: { open: "Open player", playingOn: "Playing on {name}", connecting: "Connecting to {name}…", party: "Party" },
  de: { open: "Player öffnen", playingOn: "Wiedergabe auf {name}", connecting: "Verbinde mit {name} …", party: "Party" },
});

interface MiniPlayerProps {
  onOpen: () => void;
}

export function MiniPlayer({ onOpen }: MiniPlayerProps) {
  const t = useT(messages);
  const track = usePlayer(currentTrack);
  const pendingName = usePlayer((state) => state.pendingTarget?.name ?? null);
  const remoteName = usePlayer((state) => (state.role === "remote" ? (state.target?.name ?? null) : null));
  const party = usePlayer((state) => state.role === "party");
  const deviceName = party ? t("party") : (pendingName ?? remoteName);
  const waiting = usePlayer((state) => state.waitingForNetwork);
  const positionMs = usePlayer((state) => state.positionMs);
  const durationMs = usePlayer((state) => state.durationMs);
  const [swiping, setSwiping] = useState(false);
  const swipeStartY = useRef<number | null>(null);
  const trackSwipe = useTrackSwipe(() => {
    swipeStartY.current = null;
    setSwiping(false);
  });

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
    trackSwipe.handlers.onPointerDown(event);
    swipeStartY.current = event.clientY;
    setSwiping(true);
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.key !== "Enter") return;
    onOpen();
  }

  return (
    <div
      role="group"
      aria-label={t("open")}
      tabIndex={0}
      className="relative flex h-16.5 cursor-pointer touch-none items-center gap-3 overflow-hidden rounded-3xl bg-[color-mix(in_oklab,var(--color-accent)_24%,var(--color-surface))] pr-1.5 pl-2 shadow-float"
      onClick={onOpen}
      {...trackSwipe.handlers}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
    >
      <Cover
        id={coverId(track)}
        size={120}
        className="size-12.5 shrink-0 rounded-2xl"
      />
      <TrackStrip
        swipe={trackSwipe}
        className="min-w-0 flex-1 overflow-hidden"
        neighbor={(other) => (
          <>
            <div className="truncate font-semibold">{other.title}</div>
            <div className="truncate text-sm text-text/80">{other.artist.name}</div>
          </>
        )}
      >
        <div className="truncate font-semibold">{track.title}</div>
        {waiting ? (
          <WaitingHint />
        ) : (
          <div className="flex min-w-0 gap-1 text-sm text-text/80">
            <ArtistLink
              artist={track.artist}
              className="truncate"
              draggable={false}
              onClick={(event) => event.stopPropagation()}
            />
            {deviceName !== null && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  aria-label={party ? deviceName : t(pendingName === null ? "playingOn" : "connecting", { name: deviceName })}
                  className={`max-w-[60%] shrink-0 truncate text-accent ${pendingName === null ? "" : "animate-pulse"}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    usePanels.getState().setPanel("devices");
                  }}
                >
                  {deviceName}
                </button>
              </>
            )}
          </div>
        )}
      </TrackStrip>
      <PlayPauseButton plain />
      <div className="absolute inset-x-5.5 bottom-0 h-0.75" aria-hidden="true">
        <div className="h-full rounded-full bg-accent" style={{ width: `${progress}%` }} />
      </div>
    </div>
  );
}
