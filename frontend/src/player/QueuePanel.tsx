/** Content of the "Next up" panel: the current track and what follows, to play, reorder and remove (SPEC §6.1). */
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
import type { Track } from "../lib/types";
import { Cover } from "../tracks/Cover";
import { IconButton } from "../ui/Button";
import { useContextLabel } from "./contextLabel";
import { usePanels } from "./panelStore";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: {
    nowPlaying: "Now playing",
    then: "Then",
    nextFrom: "Next from {name}",
    clear: "Clear",
    play: "Play {title}",
    empty: "Nothing is queued next.",
    remove: "Remove from queue",
    reorder: "Reorder",
    reorderHint: "Drag to reorder",
  },
  de: {
    nowPlaying: "Läuft gerade",
    then: "Danach",
    nextFrom: "Weiter mit {name}",
    clear: "Leeren",
    play: "{title} abspielen",
    empty: "Als Nächstes ist nichts eingereiht.",
    remove: "Aus der Warteschlange entfernen",
    reorder: "Verschieben",
    reorderHint: "Ziehen zum Sortieren",
  },
});

/** Uncovers the artist page: as a sheet or over the full-screen player the panel would hide it. */
function closeCoveringPanel() {
  const { fullOpen, setFullOpen } = usePanels.getState();
  if (window.innerWidth < 768 || fullOpen) setFullOpen(false);
}

interface SortableQueueRowProps {
  track: Track;
  offset: number;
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
  offset,
  reorderLabel,
  reorderHint,
  removeLabel,
  playLabel,
  onPlay,
  onRemove,
}: SortableQueueRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: offset });
  const style = transform ? { transform: CSS.Transform.toString(transform), transition } : undefined;
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`flex items-center rounded-2xl py-1 pl-2 hover:bg-surface-raised ${isDragging ? "relative z-10 bg-surface-raised opacity-80" : ""}`}
    >
      <div className="relative flex min-w-0 flex-1 items-center gap-3">
        <Cover youtubeId={track.youtube_id} hasCover={track.has_cover} size={120} className="size-11 shrink-0" />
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
            <ArtistLink artist={track.artist} onClick={closeCoveringPanel} />
          </div>
        </div>
      </div>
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

export function QueuePanel() {
  const t = useT(messages);
  const contextLabel = useContextLabel();
  const queue = usePlayer((state) => state.queue);
  const index = usePlayer((state) => state.index);
  const moveInQueue = usePlayer((state) => state.moveInQueue);
  const removeFromQueue = usePlayer((state) => state.removeFromQueue);
  const clearUpcoming = usePlayer((state) => state.clearUpcoming);
  const playFromQueue = usePlayer((state) => state.playFromQueue);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor));

  const current = index >= 0 ? queue[index] : null;
  const upcoming = queue.slice(index + 1);

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    moveInQueue(index + 1 + Number(active.id), index + 1 + Number(over.id));
  }

  return (
    <>
      {current && (
        <section>
          <h3 className="px-2 py-1 text-sm text-text-muted">{t("nowPlaying")}</h3>
          <div className="flex items-center gap-3 px-2 py-1">
            <Cover
              youtubeId={current.youtube_id}
              hasCover={current.has_cover}
              size={120}
              className="size-11 shrink-0"
            />
            <div className="min-w-0">
              <div className="truncate font-semibold text-accent">{current.title}</div>
              <div className="truncate text-sm text-text-muted">
                <ArtistLink artist={current.artist} onClick={closeCoveringPanel} />
              </div>
            </div>
          </div>
        </section>
      )}
      <section className="mt-3">
        <div className="flex min-h-9 items-center justify-between gap-3 px-2">
          <h3 className="min-w-0 truncate text-sm text-text-muted">
            {contextLabel === null ? t("then") : t("nextFrom", { name: contextLabel })}
          </h3>
          {upcoming.length > 0 && (
            <button
              type="button"
              className="min-h-9 rounded-full px-2 text-sm text-text-muted hover:text-text"
              onClick={clearUpcoming}
            >
              {t("clear")}
            </button>
          )}
        </div>
        {upcoming.length === 0 ? (
          <p className="px-2 py-2 text-sm text-text-muted">{t("empty")}</p>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis]}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={upcoming.map((_, offset) => offset)} strategy={verticalListSortingStrategy}>
              <ul>
                {upcoming.map((track, offset) => (
                  <SortableQueueRow
                    key={`${track.id}-${offset}`}
                    track={track}
                    offset={offset}
                    reorderLabel={t("reorder")}
                    reorderHint={t("reorderHint")}
                    removeLabel={t("remove")}
                    playLabel={t("play", { title: track.title })}
                    onPlay={() => playFromQueue(index + 1 + offset)}
                    onRemove={() => removeFromQueue(index + 1 + offset)}
                  />
                ))}
              </ul>
            </SortableContext>
          </DndContext>
        )}
      </section>
    </>
  );
}
