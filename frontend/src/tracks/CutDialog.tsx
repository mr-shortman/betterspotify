/** Cuts a track of the library (PUT /api/tracks/{id}/cut). It plays the whole audio, to find the times by ear. */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Pause, Play } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration, formatTime } from "../lib/format";
import type { Track } from "../lib/types";
import { streamUrl } from "../player/queue";
import { usePlayer } from "../player/store";
import { Button, IconButton } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";
import { CutFields, NO_CUT, isWhole, readCut, type CutText } from "./CutFields";
import { useCutTrack } from "./mutations";

const messages = defineMessages({
  en: {
    heading: "Cut song",
    hint: "Only the part between the two times is played, for everyone. The rest stays on the server, so you can change or undo this at any time.",
    hintPrivate: "Only the part between the two times is played. The rest stays on the server, so you can change or undo this at any time.",
    listen: "Listen",
    pause: "Pause",
    position: "Position",
    startHere: "Start here",
    endHere: "End here",
    undo: "Undo cut",
    cancel: "Cancel",
    save: "Cut",
    done: "Song cut: {title}",
    undone: "The whole song is back: {title}",
  },
  de: {
    heading: "Song schneiden",
    hint: "Gespielt wird nur der Teil zwischen den beiden Zeiten, und zwar bei allen. Der Rest bleibt auf dem Server, du kannst das also jederzeit ändern oder rückgängig machen.",
    hintPrivate: "Gespielt wird nur der Teil zwischen den beiden Zeiten. Der Rest bleibt auf dem Server, du kannst das also jederzeit ändern oder rückgängig machen.",
    listen: "Anhören",
    pause: "Pause",
    position: "Position",
    startHere: "Anfang hier",
    endHere: "Ende hier",
    undo: "Schnitt aufheben",
    cancel: "Abbrechen",
    save: "Schneiden",
    done: "Song geschnitten: {title}",
    undone: "Wieder der ganze Song: {title}",
  },
});

interface CutDialogProps {
  open: boolean;
  onClose: () => void;
  track: Track;
}

export function CutDialog({ open, onClose, track }: CutDialogProps) {
  // Mounted only while it is open, so that it starts anew and its audio stops with it.
  return open ? <OpenCutDialog onClose={onClose} track={track} /> : null;
}

function textOf(track: Track): CutText {
  if (!track.cut) return NO_CUT;
  const { start_ms: start, end_ms: end } = track.cut;
  return { start: start === 0 ? "" : formatTime(start), end: end === null ? "" : formatTime(end) };
}

function OpenCutDialog({ onClose, track }: Omit<CutDialogProps, "open">) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const show = useToast((state) => state.show);
  const cut = useCutTrack();
  const audio = useRef<HTMLAudioElement>(null);
  const [text, setText] = useState(() => textOf(track));
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  // Of a cut track the length of the whole audio is only known once it is loaded.
  const [durationMs, setDurationMs] = useState(track.cut || track.duration_s === null ? null : track.duration_s * 1000);
  const times = readCut(text, durationMs);
  const sourceId = track.cut?.source_id ?? track.youtube_id;

  useEffect(() => {
    const element = audio.current;
    return () => element?.pause();
  }, []);

  function togglePlay() {
    const element = audio.current;
    if (!element) return;
    if (!element.paused) {
      element.pause();
      return;
    }
    // Not together with the music of this device.
    const player = usePlayer.getState();
    if (player.role === "local" && player.isPlaying) player.pause();
    void element.play().catch(() => setPlaying(false));
  }

  function save(next: { start_ms: number; end_ms: number | null }) {
    cut.mutate(
      { trackId: track.id, cut: next },
      {
        onSuccess: (updated) => {
          show(t(updated.cut ? "done" : "undone", { title: track.title }));
          onClose();
        },
      },
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("heading")}
      footer={
        <>
          {track.cut && (
            <Button className="mr-auto" disabled={cut.isPending} onClick={() => save({ start_ms: 0, end_ms: null })}>
              {t("undo")}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={cut.isPending || times === null || (isWhole(times) && !track.cut)}
            onClick={() => times && save(times)}
          >
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-text-muted">{t(track.private ? "hintPrivate" : "hint")}</p>
        <audio
          ref={audio}
          src={`${streamUrl(track.id)}?v=${encodeURIComponent(sourceId)}`}
          preload="metadata"
          onLoadedMetadata={(event) => {
            const { duration } = event.currentTarget;
            if (Number.isFinite(duration)) setDurationMs(Math.round(duration * 1000));
          }}
          onTimeUpdate={(event) => setPositionMs(Math.round(event.currentTarget.currentTime * 1000))}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
        <div className="flex items-center gap-3">
          <IconButton variant="tonal" label={t(playing ? "pause" : "listen")} onClick={togglePlay}>
            {playing ? (
              <Pause size={20} fill="currentColor" aria-hidden="true" />
            ) : (
              <Play size={20} fill="currentColor" aria-hidden="true" />
            )}
          </IconButton>
          <input
            type="range"
            aria-label={t("position")}
            min={0}
            max={durationMs ?? 1}
            step={100}
            value={Math.min(positionMs, durationMs ?? 0)}
            disabled={durationMs === null}
            style={{ "--fill": `${durationMs ? Math.min(100, (positionMs / durationMs) * 100) : 0}%` } as CSSProperties}
            className="slider flex-1"
            onChange={(event) => {
              const next = Number(event.target.value);
              setPositionMs(next);
              if (audio.current) audio.current.currentTime = next / 1000;
            }}
          />
          <span className="shrink-0 text-sm text-text-muted tabular-nums">
            {formatDuration(positionMs / 1000)} / {formatDuration(durationMs === null ? null : durationMs / 1000)}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setText({ ...text, start: formatTime(positionMs) })}>{t("startHere")}</Button>
          <Button onClick={() => setText({ ...text, end: formatTime(positionMs) })}>{t("endHere")}</Button>
        </div>
        <CutFields value={text} onChange={setText} durationMs={durationMs} />
        {cut.isError && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(cut.error, locale)}
          </p>
        )}
      </div>
    </Dialog>
  );
}
