import {
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { CircleArrowDown, Heart, ListEnd, Pause, Play } from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration, formatRelative } from "../lib/format";
import { isTouchDevice } from "../lib/platform";
import { useConnection } from "../lib/connection";
import { usePlayable } from "../offline/playable";
import { useOffline } from "../offline/store";
import type { Track } from "../lib/types";
import { queueTrack } from "../player/queueToast";
import { usePlayer } from "../player/store";
import { trackStatusLabel } from "../import/statusLabels";
import { useLikeTrack } from "./mutations";
import { Cover } from "./Cover";
import { coverId } from "./coverId";
import { PrivateMark } from "./PrivateMark";
import { TrackMenu } from "./TrackMenu";
import { useSwipeToQueue } from "./useSwipeToQueue";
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
    pause: "Pause",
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
    pause: "Pause",
    like: "Gefällt mir",
    unlike: "Aus den Lieblingssongs entfernen",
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
  const online = useConnection((state) => state.online);
  return (
    <button
      type="button"
      aria-label={track.liked ? t("unlike") : t("like")}
      aria-pressed={track.liked}
      disabled={like.isPending || !online}
      className={`flex size-9 items-center justify-center rounded-full transition-opacity ${
        track.liked
          ? "text-accent"
          : "text-text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-text focus-visible:opacity-100 pointer-coarse:opacity-100"
      }`}
      onClick={(event) => {
        event.stopPropagation();
        like.mutate(track);
      }}
    >
      <Heart size={16} fill={track.liked ? "currentColor" : "none"} aria-hidden="true" />
    </button>
  );
}

/** Comes in from the left while the row is swiped, in accent color once letting go queues the track. */
function SwipeMark() {
  return (
    <span
      aria-hidden="true"
      className="absolute inset-y-1 right-full mr-2 hidden w-16 items-center justify-center rounded-2xl bg-surface-raised text-text-muted transition-colors group-data-swipe:flex group-data-[swipe=ready]:bg-accent group-data-[swipe=ready]:text-on-accent"
    >
      <ListEnd size={20} />
    </span>
  );
}

function Equalizer() {
  const isPlaying = usePlayer((state) => state.isPlaying);
  return (
    <span className="equalizer" data-paused={!isPlaying} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

export interface TrackActionsContext {
  contextPoint: ContextMenuPoint | null;
  onContextClose: () => void;
}

/** Drag & drop props a row wrapper attaches to a row via cloneElement (SortableTrackTable). */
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
  addedAt: string;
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
  /** When each track came into this list; without it the date it came into the library is shown. */
  addedAt?: ReadonlyMap<number, string>;
  startIndex?: number;
  /** Wraps every rendered row; SortableTrackTable uses it to attach dnd-kit props. */
  rowWrapper?: (track: Track, index: number, row: ReactElement<TrackRowProps>) => ReactElement;
  /** Shows a leading column for the drag handles of the wrapped rows. */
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
  addedAt,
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
  const isPlaying = usePlayer((state) => isCurrent && state.isPlaying);
  const toggle = usePlayer((state) => state.toggle);
  const PlayIcon = isPlaying ? Pause : Play;
  const swipe = useSwipeToQueue(playable, () => queueTrack(track, "addToQueue"));

  function playFromButton(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (event.detail > 1) return;
    if (isCurrent) toggle();
    else onPlay(track, index);
  }

  return (
    <tr
      ref={rowRef}
      style={rowStyle}
      tabIndex={0}
      className={`group h-15 *:touch-pan-y hover:bg-surface-raised focus-visible:bg-surface-raised [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl ${
        playable ? "" : "opacity-50"
      } ${rowClassName ?? ""}`}
      {...swipe}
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
      {dragHandle !== undefined && (
        <td className="relative w-8 align-middle">
          <SwipeMark />
          {dragHandle}
        </td>
      )}
      <td className="hidden w-11 py-1 pl-2 text-center text-text-muted tabular-nums md:table-cell">
        {/* Number and button share one fixed box, so that nothing moves on hover. */}
        <div className="mx-auto grid size-8 place-items-center *:col-start-1 *:row-start-1">
          <span className={playable ? "group-hover:invisible" : ""}>
            {isCurrent && playable ? <Equalizer /> : number}
          </span>
          {playable && (
            <button
              type="button"
              aria-label={isPlaying ? t("pause") : t("play")}
              className="invisible flex size-8 items-center justify-center rounded-full bg-accent text-on-accent group-hover:visible"
              onClick={playFromButton}
            >
              <PlayIcon size={14} fill="currentColor" aria-hidden="true" />
            </button>
          )}
        </div>
      </td>
      <td className="relative w-14 py-1 pr-1 md:pl-2">
        {dragHandle === undefined && <SwipeMark />}
        <Cover id={coverId(track)} size={120} className="size-11.5 max-w-none" />
      </td>
      <td className="w-full max-w-0 py-1 pr-2 pl-2 md:w-3/5">
        <div className={`truncate font-semibold ${isCurrent ? "text-accent" : ""}`}>{track.title}</div>
        <div className="flex items-center gap-1.5 text-sm text-text-muted">
          {downloaded && (
            <CircleArrowDown
              size={14}
              className="shrink-0 text-accent"
              role="img"
              aria-label={t("downloaded")}
            />
          )}
          {track.private && <PrivateMark />}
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
        <td className="hidden w-2/5 max-w-0 truncate px-2 py-1 text-text-muted md:table-cell">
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
        <td className="hidden px-2 py-1 text-sm whitespace-nowrap text-text-muted 2xl:table-cell">
          {formatRelative(addedAt, locale)}
        </td>
      )}
      <td className="hidden w-11 py-1 text-right md:table-cell">
        <LikeButton track={track} />
      </td>
      <td className="px-1 py-1 text-right text-sm whitespace-nowrap text-text-muted tabular-nums md:px-2">
        {ready ? (
          formatDuration(track.duration_s)
        ) : (
          <span
            className="rounded-full bg-surface-hover px-2.5 py-0.5 text-xs"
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
      <td className="w-11 py-1 text-right">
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
  addedAt,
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

  // The clip keeps a swiped row from making the page wider.
  // `relative` holds the invisible, absolutely positioned head: without it a table below the fold makes the window scroll.
  return (
    <div className="pointer-coarse:overflow-x-clip">
      <table className="relative w-full border-separate border-spacing-0 text-left">
        <thead className="sr-only">
          <tr>
            {dragColumn && <th />}
            <th className="hidden md:table-cell">{t("number")}</th>
            <th>{t("cover")}</th>
            <th>{t("title")}</th>
            {showAlbum && <th className="hidden md:table-cell">{t("album")}</th>}
            {showAdded && <th className="hidden 2xl:table-cell">{t("added")}</th>}
            <th className="hidden md:table-cell">{t("like")}</th>
            <th>{t("duration")}</th>
            <th />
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
                addedAt={addedAt?.get(track.id) ?? track.added_at}
                contextPoint={contextPoint?.trackId === track.id ? contextPoint : null}
                onContextClose={closeContextMenu}
                onOpenContextMenu={openContextMenu}
              />
            );
            return rowWrapper ? rowWrapper(track, index, row) : row;
          })}
        </tbody>
      </table>
    </div>
  );
}
