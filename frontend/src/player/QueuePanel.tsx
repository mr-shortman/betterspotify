/** Queue panel (task 035): right drawer over the content with the current and upcoming tracks, reorderable and removable. */
import { useEffect } from "react";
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
import { defineMessages, useT } from "../i18n";
import { restrictToVerticalAxis } from "../lib/dndModifiers";
import type { Track } from "../lib/types";
import { Cover } from "../tracks/Cover";
import { IconButton } from "../ui/Button";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: {
    title: "Queue",
    close: "Close queue",
    nowPlaying: "Now playing",
    nextUp: "Next up",
    empty: "Nothing is queued next.",
    remove: "Remove from queue",
    reorder: "Reorder",
    reorderHint: "Drag to reorder",
  },
  de: {
    title: "Warteschlange",
    close: "Warteschlange schließen",
    nowPlaying: "Läuft gerade",
    nextUp: "Als Nächstes",
    empty: "Als Nächstes ist nichts eingereiht.",
    remove: "Aus der Warteschlange entfernen",
    reorder: "Verschieben",
    reorderHint: "Ziehen zum Sortieren",
  },
});

interface SortableQueueRowProps {
  track: Track;
  offset: number;
  reorderLabel: string;
  reorderHint: string;
  removeLabel: string;
  onRemove: () => void;
}

/** One sortable upcoming row: drag handle, cover, title and a remove button. */
function SortableQueueRow({
  track,
  offset,
  reorderLabel,
  reorderHint,
  removeLabel,
  onRemove,
}: SortableQueueRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: offset });
  const style = transform ? { transform: CSS.Transform.toString(transform), transition } : undefined;
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-hover ${isDragging ? "opacity-60" : ""}`}
    >
      <button
        type="button"
        aria-label={reorderLabel}
        title={reorderHint}
        className="cursor-grab touch-none rounded p-1 text-text-muted hover:text-text"
        {...attributes}
        {...listeners}
      >
        <GripVertical size={14} aria-hidden="true" />
      </button>
      <Cover
        youtubeId={track.youtube_id}
        hasCover={track.has_cover}
        size={120}
        className="h-8 w-8 shrink-0"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{track.title}</div>
        <div className="truncate text-xs text-text-muted">{track.artist.name}</div>
      </div>
      <IconButton label={removeLabel} size="sm" onClick={onRemove}>
        <X size={14} aria-hidden="true" />
      </IconButton>
    </li>
  );
}

interface QueuePanelProps {
  open: boolean;
  onClose: () => void;
}

export function QueuePanel({ open, onClose }: QueuePanelProps) {
  const t = useT(messages);
  const queue = usePlayer((state) => state.queue);
  const index = usePlayer((state) => state.index);
  const moveInQueue = usePlayer((state) => state.moveInQueue);
  const removeFromQueue = usePlayer((state) => state.removeFromQueue);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor));

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const current = index >= 0 ? queue[index] : null;
  const upcoming = queue.slice(index + 1);

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    moveInQueue(index + 1 + Number(active.id), index + 1 + Number(over.id));
  }

  return (
    <aside
      aria-label={t("title")}
      className="fixed inset-x-0 bottom-0 z-40 flex max-h-[70vh] flex-col rounded-t-2xl border-t border-surface-hover bg-surface-raised pb-[env(safe-area-inset-bottom)] md:inset-x-auto md:right-0 md:top-0 md:bottom-[calc(5rem+env(safe-area-inset-bottom))] md:max-h-none md:w-[360px] md:rounded-none md:border-l md:border-t-0 md:pb-0 md:pt-[env(safe-area-inset-top)]"
    >
      <div className="flex items-center justify-between border-b border-surface-hover px-4 py-3">
        <h2 className="text-sm font-semibold">{t("title")}</h2>
        <IconButton label={t("close")} size="sm" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </IconButton>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        <section className="space-y-2">
          <h3 className="text-xs uppercase tracking-wide text-text-muted">{t("nowPlaying")}</h3>
          {current ? (
            <div className="flex items-center gap-3">
              <Cover
                youtubeId={current.youtube_id}
                hasCover={current.has_cover}
                size={120}
                className="h-10 w-10 shrink-0"
              />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{current.title}</div>
                <div className="truncate text-xs text-text-muted">{current.artist.name}</div>
              </div>
            </div>
          ) : (
            <p className="text-sm text-text-muted">{t("empty")}</p>
          )}
        </section>
        <section className="mt-4 space-y-2">
          <h3 className="text-xs uppercase tracking-wide text-text-muted">{t("nextUp")}</h3>
          {upcoming.length === 0 ? (
            <p className="text-sm text-text-muted">{t("empty")}</p>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis]}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={upcoming.map((_, offset) => offset)}
                strategy={verticalListSortingStrategy}
              >
                <ul className="space-y-1">
                  {upcoming.map((track, offset) => (
                    <SortableQueueRow
                      key={`${track.id}-${offset}`}
                      track={track}
                      offset={offset}
                      reorderLabel={t("reorder")}
                      reorderHint={t("reorderHint")}
                      removeLabel={t("remove")}
                      onRemove={() => removeFromQueue(index + 1 + offset)}
                    />
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
          )}
        </section>
      </div>
    </aside>
  );
}