/** Full-screen player (task 038, SPEC §5 and §6.1): large cover, seek bar and all controls; opens from the mini
 * player, closes by swipe down, the close button or Escape. Mobile only. */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ChevronDown,
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useT } from "../i18n";
import { formatDuration } from "../lib/format";
import { Cover } from "../tracks/Cover";
import { IconButton } from "../ui/Button";
import { StatusBarInset } from "../ui/StatusBarInset";
import { ActiveDeviceLine } from "./ActiveDeviceLine";
import { DeviceButton } from "./DeviceButton";
import { QueuePanel } from "./QueuePanel";
import { SeekSlider } from "./sliders";
import { currentTrack, usePlayer } from "./store";
import { swipeDirection } from "./swipe";
import { WaitingHint } from "./WaitingHint";

const SWIPE_THRESHOLD = 80;

const messages = defineMessages({
  en: {
    player: "Player",
    close: "Close player",
    previous: "Previous track",
    next: "Next track",
    play: "Play",
    pause: "Pause",
    seek: "Seek",
    shuffle: "Shuffle",
    repeat: "Repeat",
    repeatAll: "Repeat all",
    repeatOne: "Repeat one",
    queue: "Queue",
  },
  de: {
    player: "Player",
    close: "Player schließen",
    previous: "Vorheriger Titel",
    next: "Nächster Titel",
    play: "Abspielen",
    pause: "Pause",
    seek: "Spulen",
    shuffle: "Zufallswiedergabe",
    repeat: "Wiederholung",
    repeatAll: "Alle wiederholen",
    repeatOne: "Aktuellen Titel wiederholen",
    queue: "Warteschlange",
  },
});

interface FullscreenPlayerProps {
  open: boolean;
  onClose: () => void;
}

export function FullscreenPlayer({ open, onClose }: FullscreenPlayerProps) {
  const t = useT(messages);
  const track = usePlayer(currentTrack);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const positionMs = usePlayer((state) => state.positionMs);
  const durationMs = usePlayer((state) => state.durationMs);
  const shuffle = usePlayer((state) => state.shuffle);
  const repeat = usePlayer((state) => state.repeat);
  const play = usePlayer((state) => state.play);
  const pause = usePlayer((state) => state.pause);
  const next = usePlayer((state) => state.next);
  const previous = usePlayer((state) => state.previous);
  const toggleShuffle = usePlayer((state) => state.toggleShuffle);
  const cycleRepeat = usePlayer((state) => state.cycleRepeat);
  const [queueOpen, setQueueOpen] = useState(false);
  const [previewMs, setPreviewMs] = useState<number | null>(null);
  const [entered, setEntered] = useState(false);
  const [swiping, setSwiping] = useState(false);
  const swipeStartY = useRef<number | null>(null);

  useEffect(() => {
    if (!swiping) return;
    function onMove(event: PointerEvent) {
      if (swipeStartY.current === null) return;
      if (swipeDirection(swipeStartY.current, event.clientY, SWIPE_THRESHOLD) === "down") {
        swipeStartY.current = null;
        setSwiping(false);
        onClose();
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
  }, [swiping, onClose]);

  useEffect(() => {
    if (!open) {
      setEntered(false);
      setQueueOpen(false);
      return;
    }
    const frame = requestAnimationFrame(() => setEntered(true));
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !queueOpen) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose, queueOpen]);

  if (!open || !track) return null;

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>) {
    swipeStartY.current = event.clientY;
    setSwiping(true);
  }

  return (
    <div
      className={`fixed inset-0 z-40 flex flex-col bg-surface transition-transform duration-300 md:hidden ${
        entered ? "translate-y-0" : "translate-y-full"
      }`}
      role="dialog"
      aria-label={t("player")}
    >
      <StatusBarInset />
      <div className="flex justify-center pt-2">
        <IconButton
          label={t("close")}
          size="md"
          className="touch-none"
          onClick={onClose}
          onPointerDown={handlePointerDown}
        >
          <ChevronDown size={24} aria-hidden="true" />
        </IconButton>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-6 pb-6">
        <div
          className="w-full max-w-[min(80vw,420px)] touch-none"
          onPointerDown={handlePointerDown}
        >
          <Cover
            youtubeId={track.youtube_id}
            hasCover={track.has_cover}
            size={600}
            className="aspect-square w-full"
          />
        </div>
        <div className="w-full max-w-[min(80vw,420px)] text-center">
          <h2 className="truncate text-lg font-semibold">{track.title}</h2>
          <Link
            to={`/artists/${track.artist.id}`}
            onClick={onClose}
            className="truncate text-sm text-text-muted hover:underline"
          >
            {track.artist.name}
          </Link>
          <WaitingHint />
          <div className="flex justify-center">
            <ActiveDeviceLine />
          </div>
        </div>
      </div>

      <div className="shrink-0 px-6 pb-[calc(2rem+env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-md flex-col gap-3">
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <span>{formatDuration(Math.floor((previewMs ?? positionMs) / 1000))}</span>
            <SeekSlider label={t("seek")} onPreview={setPreviewMs} />
            <span>{formatDuration(durationMs > 0 ? Math.round(durationMs / 1000) : null)}</span>
          </div>
          <div className="flex items-center justify-center gap-2 min-[380px]:gap-3">
            <IconButton label={t("shuffle")} size="md" aria-pressed={shuffle} className={shuffle ? "text-accent" : ""} onClick={toggleShuffle}>
              <Shuffle size={20} aria-hidden="true" />
            </IconButton>
            <IconButton label={t("previous")} size="md" onClick={previous}>
              <SkipBack size={22} aria-hidden="true" />
            </IconButton>
            <IconButton
              label={isPlaying ? t("pause") : t("play")}
              size="md"
              variant="primary"
              className="h-14 w-14"
              onClick={() => (isPlaying ? pause() : play())}
            >
              {isPlaying ? <Pause size={24} aria-hidden="true" /> : <Play size={24} aria-hidden="true" />}
            </IconButton>
            <IconButton label={t("next")} size="md" onClick={next}>
              <SkipForward size={22} aria-hidden="true" />
            </IconButton>
            <IconButton
              label={repeat === "one" ? t("repeatOne") : repeat === "all" ? t("repeatAll") : t("repeat")}
              size="md"
              aria-pressed={repeat !== "off"}
              className={repeat !== "off" ? "text-accent" : ""}
              onClick={cycleRepeat}
            >
              {repeat === "one" ? (
                <Repeat1 size={20} aria-hidden="true" />
              ) : (
                <Repeat size={20} aria-hidden="true" />
              )}
            </IconButton>
          </div>
          <div className="flex items-center justify-between">
            <DeviceButton size="md" />
            <IconButton
              label={t("queue")}
              size="md"
              aria-pressed={queueOpen}
              className={queueOpen ? "text-accent" : ""}
              onClick={() => setQueueOpen(true)}
            >
              <ListMusic size={20} aria-hidden="true" />
            </IconButton>
          </div>
        </div>
      </div>

      <QueuePanel open={queueOpen} onClose={() => setQueueOpen(false)} />
    </div>
  );
}