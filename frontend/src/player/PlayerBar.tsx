import { useEffect, useRef, useState } from "react";
import {
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useT } from "../i18n";
import { formatDuration } from "../lib/format";
import { Cover } from "../tracks/Cover";
import { IconButton } from "../ui/Button";
import { QueuePanel } from "./QueuePanel";
import { currentTrack, usePlayer } from "./store";
import { WaitingHint } from "./WaitingHint";

const messages = defineMessages({
  en: {
    previous: "Previous track",
    next: "Next track",
    play: "Play",
    pause: "Pause",
    seek: "Seek",
    volume: "Volume",
    mute: "Mute",
    unmute: "Unmute",
    shuffle: "Shuffle",
    repeat: "Repeat",
    repeatAll: "Repeat all",
    repeatOne: "Repeat one",
    queue: "Queue",
  },
  de: {
    previous: "Vorheriger Titel",
    next: "Nächster Titel",
    play: "Abspielen",
    pause: "Pause",
    seek: "Spulen",
    volume: "Lautstärke",
    mute: "Stummschalten",
    unmute: "Ton an",
    shuffle: "Zufallswiedergabe",
    repeat: "Wiederholung",
    repeatAll: "Alle wiederholen",
    repeatOne: "Aktuellen Titel wiederholen",
    queue: "Warteschlange",
  },
});

export function PlayerBar() {
  const t = useT(messages);
  const track = usePlayer(currentTrack);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const positionMs = usePlayer((state) => state.positionMs);
  const durationMs = usePlayer((state) => state.durationMs);
  const volume = usePlayer((state) => state.volume);
  const play = usePlayer((state) => state.play);
  const pause = usePlayer((state) => state.pause);
  const next = usePlayer((state) => state.next);
  const previous = usePlayer((state) => state.previous);
  const seek = usePlayer((state) => state.seek);
  const setVolume = usePlayer((state) => state.setVolume);
  const shuffle = usePlayer((state) => state.shuffle);
  const repeat = usePlayer((state) => state.repeat);
  const toggleShuffle = usePlayer((state) => state.toggleShuffle);
  const cycleRepeat = usePlayer((state) => state.cycleRepeat);
  const [queueOpen, setQueueOpen] = useState(false);
  const lastNonZeroVolume = useRef(volume > 0 ? volume : 1);

  useEffect(() => {
    if (volume > 0) lastNonZeroVolume.current = volume;
  }, [volume]);

  const disabled = !track;
  const maxMs = Math.max(durationMs, positionMs, 1);

  function toggleMute() {
    if (volume > 0) {
      lastNonZeroVolume.current = volume;
      setVolume(0);
    } else {
      setVolume(lastNonZeroVolume.current || 1);
    }
  }

  return (
    <div className="hidden h-full items-center gap-4 px-4 md:flex">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {track && (
          <>
            <Cover
              youtubeId={track.youtube_id}
              hasCover={track.has_cover}
              size={120}
              className="h-14 w-14 shrink-0"
            />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{track.title}</div>
              <Link
                to={`/artists/${track.artist.id}`}
                className="truncate text-xs text-text-muted hover:underline"
              >
                {track.artist.name}
              </Link>
              <WaitingHint />
            </div>
          </>
        )}
      </div>

      <div className="flex w-full max-w-xl flex-col items-center gap-1">
        <div className="flex items-center gap-2">
          <IconButton
            label={t("shuffle")}
            size="sm"
            aria-pressed={shuffle}
            className={shuffle ? "text-accent" : ""}
            onClick={toggleShuffle}
            disabled={disabled}
          >
            <Shuffle size={18} aria-hidden="true" />
          </IconButton>
          <IconButton label={t("previous")} size="sm" onClick={previous} disabled={disabled}>
            <SkipBack size={18} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={isPlaying ? t("pause") : t("play")}
            size="md"
            variant="primary"
            onClick={() => (isPlaying ? pause() : play())}
            disabled={disabled}
          >
            {isPlaying ? (
              <Pause size={18} aria-hidden="true" />
            ) : (
              <Play size={18} aria-hidden="true" />
            )}
          </IconButton>
          <IconButton label={t("next")} size="sm" onClick={next} disabled={disabled}>
            <SkipForward size={18} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={repeat === "one" ? t("repeatOne") : repeat === "all" ? t("repeatAll") : t("repeat")}
            size="sm"
            aria-pressed={repeat !== "off"}
            className={repeat !== "off" ? "text-accent" : ""}
            onClick={cycleRepeat}
            disabled={disabled}
          >
            {repeat === "one" ? (
              <Repeat1 size={18} aria-hidden="true" />
            ) : (
              <Repeat size={18} aria-hidden="true" />
            )}
          </IconButton>
        </div>
        <div className="flex w-full items-center gap-2 text-xs text-text-muted">
          <span>{formatDuration(Math.floor(positionMs / 1000))}</span>
          <input
            type="range"
            aria-label={t("seek")}
            min={0}
            max={maxMs}
            value={Math.min(positionMs, maxMs)}
            onChange={(event) => seek(Number(event.target.value))}
            disabled={disabled}
            className="w-full accent-[var(--color-accent)]"
          />
          <span>{formatDuration(durationMs > 0 ? Math.round(durationMs / 1000) : null)}</span>
        </div>
      </div>

      <div className="flex flex-1 items-center justify-end gap-2">
        <IconButton
          label={t("queue")}
          size="sm"
          aria-pressed={queueOpen}
          className={queueOpen ? "text-accent" : ""}
          onClick={() => setQueueOpen((open) => !open)}
        >
          <ListMusic size={18} aria-hidden="true" />
        </IconButton>
        <IconButton
          label={volume > 0 ? t("mute") : t("unmute")}
          size="sm"
          onClick={toggleMute}
          disabled={disabled}
        >
          {volume > 0 ? (
            <Volume2 size={18} aria-hidden="true" />
          ) : (
            <VolumeX size={18} aria-hidden="true" />
          )}
        </IconButton>
        <input
          type="range"
          aria-label={t("volume")}
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(event) => setVolume(Number(event.target.value))}
          disabled={disabled}
          className="w-24 accent-[var(--color-accent)]"
        />
      </div>
      <QueuePanel open={queueOpen} onClose={() => setQueueOpen(false)} />
    </div>
  );
}
