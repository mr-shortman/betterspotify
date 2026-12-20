import { useRef, type MouseEvent, type ReactNode } from "react";
import { Play } from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration, formatRelative } from "../lib/format";
import type { Track } from "../lib/types";
import { trackStatusLabel } from "../import/statusLabels";
import { Cover } from "./Cover";

const messages = defineMessages({
  en: {
    number: "#",
    cover: "Cover",
    title: "Title",
    album: "Album",
    added: "Added",
    duration: "Duration",
    play: "Play",
  },
  de: {
    number: "#",
    cover: "Cover",
    title: "Titel",
    album: "Album",
    added: "Hinzugefügt",
    duration: "Dauer",
    play: "Abspielen",
  },
});

interface TrackTableProps {
  tracks: Track[];
  onPlay: (track: Track, index: number) => void;
  currentTrackId?: number | null;
  renderActions?: (track: Track, index: number) => ReactNode;
  showAlbum?: boolean;
  showAdded?: boolean;
  startIndex?: number;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("a, button, input, select, textarea") !== null;
}

interface TrackRowProps {
  track: Track;
  index: number;
  number: number;
  onPlay: (track: Track, index: number) => void;
  currentTrackId: number | null;
  renderActions?: (track: Track, index: number) => ReactNode;
  showAlbum: boolean;
  showAdded: boolean;
}

function TrackRow({
  track,
  index,
  number,
  onPlay,
  currentTrackId,
  renderActions,
  showAlbum,
  showAdded,
}: TrackRowProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const lastPlayAt = useRef(0);
  const ready = track.status === "ready";
  const isCurrent = currentTrackId === track.id;

  function playFromButton(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (event.type === "click" && event.detail > 1) return;
    const now = Date.now();
    if (now - lastPlayAt.current < 300) return;
    lastPlayAt.current = now;
    onPlay(track, index);
  }

  return (
    <tr
      tabIndex={0}
      className={`group h-14 border-b border-surface-hover/60 outline-none focus-visible:bg-surface-hover ${
        isCurrent ? "bg-accent/10" : ""
      } ${ready ? "" : "opacity-50"}`}
      onDoubleClick={(event) => {
        if (!ready || isInteractiveTarget(event.target)) return;
        onPlay(track, index);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !ready) return;
        if (event.target !== event.currentTarget || isInteractiveTarget(event.target)) return;
        event.preventDefault();
        onPlay(track, index);
      }}
    >
      <td className="px-2 py-1 text-right text-text-muted">
        {ready ? (
          <>
            <span className="group-hover:hidden">{number}</span>
            <button
              type="button"
              aria-label={t("play")}
              className="hidden rounded-full bg-accent p-1.5 text-white group-hover:inline-flex"
              onClick={playFromButton}
              onDoubleClick={playFromButton}
            >
              <Play size={12} aria-hidden="true" />
            </button>
          </>
        ) : (
          <span>{number}</span>
        )}
      </td>
      <td className="px-2 py-1">
        <Cover youtubeId={track.youtube_id} hasCover={track.has_cover} size={120} className="h-10 w-10" />
      </td>
      <td className="min-w-0 px-2 py-1">
        <div className="truncate font-medium">{track.title}</div>
        <Link
          to={`/artists/${track.artist.id}`}
          className="truncate text-xs text-text-muted hover:underline"
          onClick={(event) => event.stopPropagation()}
        >
          {track.artist.name}
        </Link>
      </td>
      {showAlbum && (
        <td className="truncate px-2 py-1 text-text-muted">
          {track.album ? (
            <Link
              to={`/albums/${track.album.id}`}
              className="hover:underline"
              onClick={(event) => event.stopPropagation()}
            >
              {track.album.title}
            </Link>
          ) : (
            ""
          )}
        </td>
      )}
      {showAdded && (
        <td className="px-2 py-1 text-text-muted">{formatRelative(track.added_at, locale)}</td>
      )}
      <td className="px-2 py-1 text-right text-text-muted">
        {ready ? (
          formatDuration(track.duration_s)
        ) : (
          <span
            className="rounded bg-surface-hover px-2 py-0.5 text-xs"
            title={
              track.status === "failed" && track.error_code
                ? errorMessage(track.error_code, locale)
                : undefined
            }
          >
            {trackStatusLabel(track.status, locale)}
          </span>
        )}
      </td>
      {renderActions && <td className="px-2 py-1 text-right">{renderActions(track, index)}</td>}
    </tr>
  );
}

export function TrackTable({
  tracks,
  onPlay,
  currentTrackId = null,
  renderActions,
  showAlbum = true,
  showAdded = true,
  startIndex = 0,
}: TrackTableProps) {
  const t = useT(messages);

  return (
    <table className="w-full border-collapse text-left text-sm">
      <thead>
        <tr className="border-b border-surface-hover text-xs uppercase text-text-muted">
          <th className="w-10 px-2 py-2 text-right">{t("number")}</th>
          <th className="w-12 px-2 py-2">{t("cover")}</th>
          <th className="px-2 py-2">{t("title")}</th>
          {showAlbum && <th className="px-2 py-2">{t("album")}</th>}
          {showAdded && <th className="px-2 py-2">{t("added")}</th>}
          <th className="px-2 py-2 text-right">{t("duration")}</th>
          {renderActions && <th className="w-12 px-2 py-2" />}
        </tr>
      </thead>
      <tbody>
        {tracks.map((track, index) => (
          <TrackRow
            key={track.id}
            track={track}
            index={index}
            number={startIndex + index + 1}
            onPlay={onPlay}
            currentTrackId={currentTrackId}
            renderActions={renderActions}
            showAlbum={showAlbum}
            showAdded={showAdded}
          />
        ))}
      </tbody>
    </table>
  );
}
