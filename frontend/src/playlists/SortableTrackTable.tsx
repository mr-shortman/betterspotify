/** Sortable playlist track table: dnd-kit rows with a drag handle and an optimistic reorder mutation. */
import { useCallback, useMemo, type ReactElement } from "react";
import { cloneElement } from "react";
import { GripVertical } from "lucide-react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useT } from "../i18n";
import { useSubmitChange } from "../offline/sendChanges";
import { restrictToVerticalAxis } from "../lib/dndModifiers";
import type { PlaylistDetail, PlaylistEntry, Track } from "../lib/types";
import { TrackTable, type TrackRowProps } from "../tracks/TrackTable";
import type { MenuItem } from "../ui/Menu";

const messages = defineMessages({
  en: {
    reorder: "Reorder",
    reorderHint: "Drag to reorder",
  },
  de: {
    reorder: "Verschieben",
    reorderHint: "Ziehen zum Sortieren",
  },
});

interface SortableRowProps {
  trackId: number;
  row: ReactElement<TrackRowProps>;
  label: string;
  hint: string;
}

/** One sortable row: attaches the dnd-kit ref, transform and the drag handle to the wrapped TrackRow. */
function SortableRow({ trackId, row, label, hint }: SortableRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: trackId });
  return cloneElement(row, {
    rowRef: setNodeRef,
    rowStyle: transform ? { transform: CSS.Transform.toString(transform), transition } : undefined,
    rowClassName: isDragging ? "opacity-60" : undefined,
    dragHandle: (
      <button
        type="button"
        aria-label={label}
        title={hint}
        data-drag-handle
        className="flex h-11 w-8 cursor-grab touch-none items-center justify-center rounded-full text-text-muted hover:text-text"
        {...attributes}
        {...listeners}
      >
        <GripVertical size={16} aria-hidden="true" />
      </button>
    ),
  });
}

interface SortableTrackTableProps {
  entries: PlaylistEntry[];
  currentTrackId?: number | null;
  onPlay: (track: Track, index: number) => void;
  /** Called with the row indices when a drag ends on a different row. */
  onReorder: (from: number, to: number) => void;
  addedAt?: ReadonlyMap<number, string>;
  extraItems?: (track: Track) => MenuItem[];
}

export function SortableTrackTable({
  entries,
  currentTrackId = null,
  onPlay,
  onReorder,
  addedAt,
  extraItems,
}: SortableTrackTableProps) {
  const t = useT(messages);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor));
  const ids = useMemo(() => entries.map((entry) => entry.track.id), [entries]);

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(Number(active.id));
    const to = ids.indexOf(Number(over.id));
    if (from < 0 || to < 0 || from === to) return;
    onReorder(from, to);
  }

  const rowWrapper = useCallback(
    (track: Track, _index: number, row: ReactElement<TrackRowProps>): ReactElement => (
      <SortableRow key={track.id} trackId={track.id} row={row} label={t("reorder")} hint={t("reorderHint")} />
    ),
    [t],
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis]}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <TrackTable
          tracks={entries.map((entry) => entry.track)}
          onPlay={onPlay}
          currentTrackId={currentTrackId}
          addedAt={addedAt}
          extraItems={extraItems}
          rowWrapper={rowWrapper}
          dragColumn
        />
      </SortableContext>
    </DndContext>
  );
}

export interface PlaylistReorder {
  /** Applies a drop: moves `from` to `to` in the cached playlist order and sends the complete new order. */
  reorder: (from: number, to: number) => void;
  error: Error | null;
  isPending: boolean;
}

/**
 * Reorder mutation for a playlist: updates the cached order immediately, PATCHes the complete list of track ids
 * and refetches afterwards; on error (e.g. order_mismatch) the previous order is restored and the error kept.
 */
export function usePlaylistReorder(playlistId: number): PlaylistReorder {
  const queryClient = useQueryClient();
  const submit = useSubmitChange();
  const mutation = useMutation({
    mutationFn: (trackIds: number[]) => submit({ type: "order", playlist_id: playlistId, track_ids: trackIds }),
    onMutate: async (trackIds) => {
      await queryClient.cancelQueries({ queryKey: ["playlist", playlistId] });
      const previous = queryClient.getQueryData<PlaylistDetail>(["playlist", playlistId]);
      if (previous) {
        const byId = new Map(previous.entries.map((entry) => [entry.track.id, entry]));
        const entries = trackIds.flatMap((trackId, position) => {
          const entry = byId.get(trackId);
          return entry ? [{ ...entry, position }] : [];
        });
        queryClient.setQueryData(["playlist", playlistId], { ...previous, entries });
      }
      return { previous };
    },
    onError: (_error, _trackIds, context) => {
      if (context?.previous) queryClient.setQueryData(["playlist", playlistId], context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["playlist", playlistId] });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
    },
  });

  const reorder = useCallback(
    (from: number, to: number) => {
      const detail = queryClient.getQueryData<PlaylistDetail>(["playlist", playlistId]);
      const trackIds = (detail?.entries ?? []).map((entry) => entry.track.id);
      if (from === to || from < 0 || to < 0 || from >= trackIds.length || to >= trackIds.length) return;
      mutation.mutate(arrayMove(trackIds, from, to));
    },
    [queryClient, playlistId, mutation.mutate],
  );

  return { reorder, error: mutation.error, isPending: mutation.isPending };
}