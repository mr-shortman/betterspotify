import {
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { CircleArrowDown, Heart, Play } from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration, formatRelative } from "../lib/format";
import { isTouchDevice } from "../lib/platform";
import { usePlayable } from "../offline/playable";
import { useOffline } from "../offline/store";
import type { Track } from "../lib/types";
import { trackStatusLabel } from "../import/statusLabels";
import { useLikeTrack } from "./mutations";
import { Cover } from "./Cover";
import { TrackMenu } from "./TrackMenu";
import type { MenuItem } from "../ui/Menu";

const messages = defineMessages({
  en: {
    number: "#",
    cover: "Cover",
    title: "Title",
    album: "Album",
    added: "Added",
    duration: "Duration",
    play: "Play",
    like: "Like",
    unlike: "Remove from liked songs",
    downloaded: "Downloaded",
  },
  de: {
    number: "#",
    cover: "Cover",
    title: "Titel",
    album: "Album",
    added: "Hinzugefügt",
    duration: "Dauer",
    play: "Abspielen",
    like: "Gefällt mir",
    unlike: "Aus den Favoriten entfernen",
    downloaded: "Heruntergeladen",
  },
});

export interface ContextMenuPoint {
  trackId: number;
  x: number;
  y: number;
  seq: number;
}

function LikeButton({ track }: { track: Track }) {
  const t = useT(messages);
  const like = useLikeTrack();
  return (
    <button
      type="button"
      aria-label={track.liked ? t("unlike") : t("like")}
      aria-pressed={track.liked}
      disabled={like.isPending}
      className={`rounded-full p-1.5 ${track.liked ? "text-accent" : "text-text-muted hover:text-text"}`}
      onClick={(event) => {
        event.stopPropagation();
        like.mutate(track);
      }}
    >
      <Heart size={16} fill={track.liked ? "currentColor" : "none"} aria-hidden="true" />
    </button>
  );
}

export interface TrackActionsContext {
  contextPoint: ContextMenuPoint | null;
  onContextClose: () => void;
}

/** Drag & drop props a row wrapper attaches to a row via cloneElement (task 033, SortableTrackTable). */
export interface TrackRowDragProps {
  rowRef?: Ref<HTMLTableRowElement>;
  rowStyle?: CSSProperties;
  rowClassName?: string;
  dragHandle?: ReactNode;
}

export interface TrackRowProps extends TrackRowDragProps {
  track: Track;
  index: number;
  number: number;
  onPlay: (track: Track, index: number) => void;
  currentTrackId: number | null;
  renderActions: (track: Track, index: number, context: TrackActionsContext) => ReactNode;
  showAlbum: boolean;
  showAdded: boolean;
  contextPoint: ContextMenuPoint | null;
  onContextClose: () => void;
  onOpenContextMenu: (trackId: number, x: number, y: number) => void;
}

interface TrackTableProps {
  tracks: Track[];
  onPlay: (track: Track, index: number) => void;
  currentTrackId?: number | null;
  renderActions?: (track: Track, index: number, context: TrackActionsContext) => ReactNode;
  extraItems?: (track: Track) => MenuItem[];
  showAlbum?: boolean;
  showAdded?: boolean;
  startIndex?: number;
  /** Wraps every rendered row; SortableTrackTable (task 033) uses it to attach dnd-kit props. */
  rowWrapper?: (track: Track, index: number, row: ReactElement<TrackRowProps>) => ReactElement;
  /** Shows a leading column for the drag handles of the wrapped rows (task 033). */
  dragColumn?: boolean;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("a, button, input, select, textarea") !== null;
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
  contextPoint,
  onContextClose,
  onOpenContextMenu,
  rowRef,
  rowStyle,
  rowClassName,
  dragHandle,
}: TrackRowProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const ready = track.status === "ready";
  const playable = usePlayable(track);
  const downloaded = useOffline((state) => state.available.has(track.youtube_id));
  const isCurrent = currentTrackId === track.id;

  function playFromButton(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (event.detail > 1) return;
    onPlay(track, index);
  }

  return (
    <tr
      ref={rowRef}
      style={rowStyle}
      tabIndex={0}
      className={`group h-14 border-b border-surface-hover/60 outline-none focus-visible:bg-surface-hover ${
        isCurrent ? "bg-accent/10" : ""
      } ${playable ? "" : "opacity-50"} ${rowClassName ?? ""}`}
      onClick={(event) => {
        if (!isTouchDevice() || !playable || isInteractiveTarget(event.target)) return;
        onPlay(track, index);
      }}
      onDoubleClick={(event) => {
        if (isTouchDevice() || !playable || isInteractiveTarget(event.target)) return;
        onPlay(track, index);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !playable) return;
        if (event.target !== event.currentTarget || isInteractiveTarget(event.target)) return;
        event.preventDefault();
        onPlay(track, index);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onOpenContextMenu(track.id, event.clientX, event.clientY);
      }}
    >
      {dragHandle !== undefined && <td className="w-8 px-2 py-1 align-middle">{dragHandle}</td>}
      <td className="hidden px-2 py-1 text-right text-text-muted md:table-cell">
        {playable ? (
          <>
            <span className="group-hover:hidden">{number}</span>
            <button
              type="button"
              aria-label={t("play")}
              className="hidden rounded-full bg-accent p-1.5 text-white group-hover:inline-flex"
              onClick={playFromButton}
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
      <td className="w-full max-w-0 px-2 py-1 md:w-auto md:max-w-none">
        <div className="truncate font-medium">{track.title}</div>
        <div className="flex items-center gap-1 text-xs text-text-muted">
          {downloaded && (
            <CircleArrowDown
              size={12}
              className="shrink-0 text-accent"
              role="img"
              aria-label={t("downloaded")}
            />
          )}
          <Link
            to={`/artists/${track.artist.id}`}
            className="truncate hover:underline"
            onClick={(event) => event.stopPropagation()}
          >
            {track.artist.name}
          </Link>
        </div>
      </td>
      {showAlbum && (
        <td className="hidden truncate px-2 py-1 text-text-muted md:table-cell">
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
        <td className="hidden px-2 py-1 text-text-muted md:table-cell">
          {formatRelative(track.added_at, locale)}
        </td>
      )}
      <td className="hidden px-2 py-1 text-right md:table-cell">
        <LikeButton track={track} />
      </td>
      <td className="hidden px-2 py-1 text-right text-text-muted md:table-cell">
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
      <td className="px-2 py-1 text-right">
        {renderActions(track, index, { contextPoint, onContextClose })}
      </td>
    </tr>
  );
}

export function TrackTable({
  tracks,
  onPlay,
  currentTrackId = null,
  renderActions,
  extraItems,
  showAlbum = true,
  showAdded = true,
  startIndex = 0,
  rowWrapper,
  dragColumn = false,
}: TrackTableProps) {
  const t = useT(messages);
  const [contextPoint, setContextPoint] = useState<ContextMenuPoint | null>(null);
  const contextSeq = useRef(0);

  function openContextMenu(trackId: number, x: number, y: number) {
    contextSeq.current += 1;
    setContextPoint({ trackId, x, y, seq: contextSeq.current });
  }

  function closeContextMenu() {
    setContextPoint(null);
  }

  const renderRowActions =
    renderActions ??
    ((track: Track, _index: number, context: TrackActionsContext) => (
      <TrackMenu
        track={track}
        extraItems={extraItems?.(track)}
        contextPoint={context.contextPoint}
        onContextClose={context.onContextClose}
      />
    ));

  return (
    <table className="w-full border-collapse text-left text-sm">
      <thead>
        <tr className="border-b border-surface-hover text-xs uppercase text-text-muted">
          {dragColumn && <th className="w-8 px-2 py-2" />}
          <th className="hidden w-10 px-2 py-2 text-right md:table-cell">{t("number")}</th>
          <th className="w-12 px-2 py-2">{t("cover")}</th>
          <th className="w-full max-w-0 px-2 py-2 md:w-auto md:max-w-none">{t("title")}</th>
          {showAlbum && <th className="hidden px-2 py-2 md:table-cell">{t("album")}</th>}
          {showAdded && <th className="hidden px-2 py-2 md:table-cell">{t("added")}</th>}
          <th className="w-10 px-2 py-2">
            <span className="sr-only">{t("like")}</span>
          </th>
          <th className="px-2 py-2 text-right">{t("duration")}</th>
          <th className="w-12 px-2 py-2" />
        </tr>
      </thead>
      <tbody>
        {tracks.map((track, index) => {
          const row = (
            <TrackRow
              key={track.id}
              track={track}
              index={index}
              number={startIndex + index + 1}
              onPlay={onPlay}
              currentTrackId={currentTrackId}
              renderActions={renderRowActions}
              showAlbum={showAlbum}
              showAdded={showAdded}
              contextPoint={contextPoint?.trackId === track.id ? contextPoint : null}
              onContextClose={closeContextMenu}
              onOpenContextMenu={openContextMenu}
            />
          );
          return rowWrapper ? rowWrapper(track, index, row) : row;
        })}
      </tbody>
    </table>
  );
}
