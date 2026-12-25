/**
 * Content of the "Next up" panel: the current track, what the user queued and how the playlist or album goes on, to play,
 * reorder and remove.
 */
import { useMemo } from "react";
import { GripVertical, X } from "lucide-react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArtistLink } from "../artists/ArtistLink";
import { defineMessages, useT } from "../i18n";
import { restrictToVerticalAxis } from "../lib/dndModifiers";
import { Cover } from "../tracks/Cover";
import { coverId } from "../tracks/coverId";
import { IconButton } from "../ui/Button";
import { useContextLabel } from "./contextLabel";
import { usePanels } from "./panelStore";
import { queuedEnd, suggestedIds, type QueueTrack } from "./queue";
import { usePlayer } from "./store";
import { KeepSuggestionButton, SuggestionMark } from "./suggestions";

const messages = defineMessages({
  en: {
    nowPlaying: "Now playing",
    queued: "Next in queue",
    clearQueue: "Clear queue",
    then: "Then",
    nextFrom: "Next from {name}",
    clear: "Clear",
    play: "Play {title}",
    empty: "Nothing is queued next.",
    remove: "Remove from queue",
    reorder: "Reorder",
    reorderHint: "Drag to reorder",
    addedBy: "added by {name}",
    guest: "a guest",
  },
  de: {
    nowPlaying: "Läuft gerade",
    queued: "In der Warteschlange",
    clearQueue: "Warteschlange leeren",
    then: "Danach",
    nextFrom: "Weiter mit {name}",
    clear: "Leeren",
    play: "{title} abspielen",
    empty: "Als Nächstes ist nichts eingereiht.",
    remove: "Aus der Warteschlange entfernen",
    reorder: "Verschieben",
    reorderHint: "Ziehen zum Sortieren",
    addedBy: "von {name}",
    guest: "einem Gast",
  },
});

/** Uncovers the artist page: as a sheet or over the full-screen player the panel would hide it. */
function closeCoveringPanel() {
  const { fullOpen, setFullOpen } = usePanels.getState();
  if (window.innerWidth < 768 || fullOpen) setFullOpen(false);
}

/** In a party: who wished for the song. */
function AddedBy({ track }: { track: QueueTrack }) {
  const t = useT(messages);
  const addedBy = track.entry?.addedBy;
  if (!addedBy) return null;
  return <span> · {t("addedBy", { name: addedBy.name ?? t("guest") })}</span>;
}

/** What the smart shuffle added to the list. */
function useSuggestions(): ReadonlySet<number> {
  const queue = usePlayer((state) => state.queue);
  const originalQueue = usePlayer((state) => state.originalQueue);
  const smartShuffle = usePlayer((state) => state.smartShuffle);
  return useMemo(() => suggestedIds(queue, originalQueue, smartShuffle), [queue, originalQueue, smartShuffle]);
}

interface SortableQueueRowProps {
  track: QueueTrack;
  suggested: boolean;
  position: number;
  reorderLabel: string;
  reorderHint: string;
  removeLabel: string;
  playLabel: string;
  onPlay: () => void;
  onRemove: () => void;
}

/** One sortable upcoming row: cover, title, artist, a remove button and the drag handle. */
function SortableQueueRow({
  track,
  suggested,
  position,
  reorderLabel,
  reorderHint,
  removeLabel,
  playLabel,
  onPlay,
  onRemove,
}: SortableQueueRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: position });
  const style = transform ? { transform: CSS.Transform.toString(transform), transition } : undefined;
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`flex items-center rounded-2xl py-1 pl-2 hover:bg-surface-raised ${isDragging ? "relative z-10 bg-surface-raised opacity-80" : ""}`}
    >
      <div className="relative flex min-w-0 flex-1 items-center gap-3">
        <Cover id={coverId(track)} size={120} className="size-11 shrink-0" />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            aria-label={playLabel}
            className="stretched block w-full truncate text-left font-medium"
            onClick={onPlay}
          >
            {track.title}
          </button>
          <div className="truncate text-sm text-text-muted">
            {suggested && <><SuggestionMark compact /> </>}
            <ArtistLink artist={track.artist} onClick={closeCoveringPanel} />
            <AddedBy track={track} />
          </div>
        </div>
      </div>
      {suggested && <KeepSuggestionButton track={track} />}
      <IconButton label={removeLabel} size="sm" className="text-text-muted" onClick={onRemove}>
        <X size={16} aria-hidden="true" />
      </IconButton>
      <button
        type="button"
        aria-label={reorderLabel}
        title={reorderHint}
        className="flex h-11 w-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-full text-text-muted hover:text-text"
        {...attributes}
        {...listeners}
      >
        <GripVertical size={16} aria-hidden="true" />
      </button>
    </li>
  );
}

interface QueueSectionProps {
  title: string;
  clearLabel: string;
  /** The part of the queue from `start` up to `end`. */
  start: number;
  end: number;
  onClear: () => void;
}

/** One part of what comes next. Tracks are moved within it. */
function QueueSection({ title, clearLabel, start, end, onClear }: QueueSectionProps) {
  const t = useT(messages);
  const queue = usePlayer((state) => state.queue);
  const moveInQueue = usePlayer((state) => state.moveInQueue);
  const removeFromQueue = usePlayer((state) => state.removeFromQueue);
  const playFromQueue = usePlayer((state) => state.playFromQueue);
  const suggestions = useSuggestions();
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor));
  const tracks = queue.slice(start, end);

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (over && active.id !== over.id) moveInQueue(Number(active.id), Number(over.id));
  }

  return (
    <section className="mt-3">
      <div className="flex min-h-9 items-center justify-between gap-3 px-2">
        <h3 className="min-w-0 truncate text-sm text-text-muted">{title}</h3>
        {tracks.length > 0 && (
          <button
            type="button"
            aria-label={clearLabel}
            className="min-h-9 shrink-0 rounded-full px-2 text-sm text-text-muted hover:text-text"
            onClick={onClear}
          >
            {t("clear")}
          </button>
        )}
      </div>
      {tracks.length === 0 ? (
        <p className="px-2 py-2 text-sm text-text-muted">{t("empty")}</p>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis]}
          onDragEnd={handleDragEnd}
        >
          <SortableContext items={tracks.map((_, offset) => start + offset)} strategy={verticalListSortingStrategy}>
            <ul>
              {tracks.map((track, offset) => (
                <SortableQueueRow
                  key={`${track.id}-${offset}`}
                  track={track}
                  suggested={!track.queued && suggestions.has(track.id)}
                  position={start + offset}
                  reorderLabel={t("reorder")}
                  reorderHint={t("reorderHint")}
                  removeLabel={t("remove")}
                  playLabel={t("play", { title: track.title })}
                  onPlay={() => playFromQueue(start + offset)}
                  onRemove={() => removeFromQueue(start + offset)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
    </section>
  );
}

export function QueuePanel() {
  const t = useT(messages);
  const contextLabel = useContextLabel();
  const queue = usePlayer((state) => state.queue);
  const index = usePlayer((state) => state.index);
  const clearUpcoming = usePlayer((state) => state.clearUpcoming);

  const suggestions = useSuggestions();

  const current = index >= 0 ? queue[index] : null;
  const isSuggestion = current != null && !current.queued && suggestions.has(current.id);
  const end = queuedEnd(queue, index);
  const hasQueued = end > index + 1;

  return (
    <>
      {current && (
        <section>
          <h3 className="px-2 py-1 text-sm text-text-muted">{t("nowPlaying")}</h3>
          <div className="flex items-center gap-3 px-2 py-1">
            <Cover
              id={coverId(current)}
              size={120}
              className="size-11 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold text-accent">{current.title}</div>
              <div className="truncate text-sm text-text-muted">
                {isSuggestion && <><SuggestionMark compact /> </>}
                <ArtistLink artist={current.artist} onClick={closeCoveringPanel} />
                <AddedBy track={current} />
              </div>
            </div>
            {isSuggestion && <KeepSuggestionButton track={current} />}
          </div>
        </section>
      )}
      {hasQueued && (
        <QueueSection
          title={t("queued")}
          clearLabel={t("clearQueue")}
          start={index + 1}
          end={end}
          onClear={() => clearUpcoming("queued")}
        />
      )}
      {(!hasQueued || end < queue.length) && (
        <QueueSection
          title={contextLabel === null ? t("then") : t("nextFrom", { name: contextLabel })}
          clearLabel={t("clear")}
          start={end}
          end={queue.length}
          onClear={() => clearUpcoming("context")}
        />
      )}
    </>
  );
}
