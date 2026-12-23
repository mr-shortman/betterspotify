/** Playlist page: cover, info and track list; owners edit, delete and reorder, others can follow, all can sort and fork. */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { GitFork, ListX, Merge, MoreHorizontal, Pencil, Share2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import { useSortChoice } from "../lib/sortChoice";
import type { PlaylistDetail, Track } from "../lib/types";
import { ListTools } from "../library/ListTools";
import { SortOrderButton } from "../library/SortOrderButton";
import { PlayActions } from "../player/PlayActions";
import { currentTrack, usePlayer } from "../player/store";
import { DownloadButton } from "../offline/DownloadButton";
import { Button, IconButton } from "../ui/Button";
import { DetailHeader } from "../ui/DetailHeader";
import { ConfirmDialog } from "../ui/Dialog";
import { Menu, type MenuItem } from "../ui/Menu";
import { Spinner } from "../ui/Spinner";
import { EditPlaylistDialog } from "./EditPlaylistDialog";
import { ForkPlaylistDialog } from "./ForkPlaylistDialog";
import { MergePlaylistsDialog } from "./MergePlaylistsDialog";
import { PlaylistCover } from "./PlaylistCover";
import { SortableTrackTable, usePlaylistReorder } from "./SortableTrackTable";
import { sortKind, sortTracks, type TrackSort } from "../tracks/sortTracks";
import { TrackTable } from "../tracks/TrackTable";

const messages = defineMessages({
  en: {
    playlistLabel: "Playlist",
    private: "Private",
    shared: "Shared",
    collaborative: "Collaborative",
    trackCount: "{count} tracks",
    follow: "Follow",
    following: "Following",
    share: "Share",
    edit: "Edit",
    delete: "Delete",
    deleteTitle: "Delete playlist",
    deleteMessage: "Really delete “{name}”? Its tracks stay in the library.",
    removeFromPlaylist: "Remove from this playlist",
    empty: "Find tracks in Search or the Library and add them with the … menu.",
    options: "Playlist options",
    fork: "Fork playlist",
    merge: "Merge playlists",
    sortCustom: "Custom order",
    sortAdded: "Date added",
    sortTitle: "Title",
    sortArtist: "Artist",
    sortAlbum: "Album",
    sortDuration: "Duration",
  },
  de: {
    playlistLabel: "Playlist",
    private: "Privat",
    shared: "Geteilt",
    collaborative: "Gemeinsam",
    trackCount: "{count} Titel",
    follow: "Folgen",
    following: "Gefolgt",
    share: "Teilen",
    edit: "Bearbeiten",
    delete: "Löschen",
    deleteTitle: "Playlist löschen",
    deleteMessage: "„{name}“ wirklich löschen? Die Titel bleiben in der Bibliothek.",
    removeFromPlaylist: "Aus dieser Playlist entfernen",
    empty: "Finde Titel in der Suche oder Bibliothek und füge sie über das …-Menü hinzu.",
    options: "Playlist-Optionen",
    fork: "Playlist forken",
    merge: "Playlists zusammenfügen",
    sortCustom: "Eigene Reihenfolge",
    sortAdded: "Hinzugefügt",
    sortTitle: "Titel",
    sortArtist: "Künstler",
    sortAlbum: "Album",
    sortDuration: "Dauer",
  },
});

const SORT_ORDERS = [
  { by: "custom", order: "asc" },
  { by: "added", order: "desc" },
  { by: "title", order: "asc" },
  { by: "artist", order: "asc" },
  { by: "album", order: "asc" },
  { by: "duration", order: "asc" },
] as const;

export function PlaylistPage() {
  const { id } = useParams<{ id: string }>();
  const playlistId = Number(id);
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = useState<"name" | "visibility" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const { sort, setBy, flip } = useSortChoice<TrackSort>(`playlist:${playlistId}`, SORT_ORDERS);
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  const detailQuery = useQuery({
    queryKey: ["playlist", playlistId],
    queryFn: () => api.get<PlaylistDetail>(`/api/playlists/${playlistId}`),
  });
  const detail = detailQuery.data;
  const allEntries = detail?.entries;
  const entries = useMemo(
    () =>
      sortTracks(
        (allEntries ?? []).map((entry) => ({ ...entry, added: Date.parse(entry.added_at) })),
        { by: sort.by, order: sort.order },
      ),
    [allEntries, sort.by, sort.order],
  );
  const addedAt = useMemo(
    () => new Map((allEntries ?? []).map((entry) => [entry.track.id, entry.added_at])),
    [allEntries],
  );

  const reorder = usePlaylistReorder(playlistId);

  const follow = useMutation({
    mutationFn: async () => {
      if (detail?.followed) await api.delete<void>(`/api/playlists/${playlistId}/follow`);
      else await api.put<void>(`/api/playlists/${playlistId}/follow`);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["playlist", playlistId] });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
    },
  });

  const removeEntry = useMutation({
    mutationFn: (trackId: number) =>
      api.delete<void>(`/api/playlists/${playlistId}/tracks`, { track_ids: [trackId] }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["playlist", playlistId] });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
    },
  });

  const deletePlaylist = useMutation({
    mutationFn: () => api.delete<void>(`/api/playlists/${playlistId}`),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ["playlist", playlistId] });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
      navigate("/library");
    },
  });

  if (detailQuery.isPending) {
    return (
      <div className="page">
        <Spinner />
      </div>
    );
  }
  if (detailQuery.isError || !detail) {
    return (
      <div className="page">
        <p className="text-sm text-danger">{errorMessage(detailQuery.error, locale)}</p>
      </div>
    );
  }

  const tracks = entries.map((entry) => entry.track);
  const actionError = removeEntry.error ?? follow.error ?? deletePlaylist.error;
  const visibilityLabel =
    detail.visibility === "private" ? t("private") : detail.visibility === "shared" ? t("shared") : t("collaborative");

  function playFromRow(_track: Track, index: number) {
    playContext(tracks, index, { type: "playlist", id: playlistId });
  }

  function canRemove(trackId: number): boolean {
    return entries.some((entry) => entry.track.id === trackId && entry.can_remove);
  }

  const extraItems = (track: Track): MenuItem[] =>
    canRemove(track.id)
      ? [
          {
            label: t("removeFromPlaylist"),
            icon: <ListX size={16} aria-hidden="true" />,
            danger: true,
            onSelect: () => removeEntry.mutate(track.id),
          },
        ]
      : [];

  // In the menu and not next to it: the row of buttons has to fit on a phone.
  const editItem: MenuItem = {
    label: t("edit"),
    icon: <Pencil size={16} aria-hidden="true" />,
    onSelect: () => setEditOpen("name"),
  };
  const menuItems: MenuItem[] = [
    ...(detail.is_owner ? [editItem] : []),
    { label: t("fork"), icon: <GitFork size={16} aria-hidden="true" />, onSelect: () => setForkOpen(true) },
    { label: t("merge"), icon: <Merge size={16} aria-hidden="true" />, onSelect: () => setMergeOpen(true) },
  ];

  return (
    <div className="page">
      <DetailHeader
        cover={<PlaylistCover playlist={detail} size={600} className="h-full w-full rounded-none" />}
        kind={`${t("playlistLabel")} · ${visibilityLabel}`}
        title={detail.name}
        actions={
          <>
            <PlayActions tracks={tracks} context={{ type: "playlist", id: playlistId }} />
            <DownloadButton
              source={{
                key: `playlist:${playlistId}`,
                type: "playlist",
                id: playlistId,
                name: detail.name,
                tracks,
              }}
            />
            {!detail.is_owner && (
              <Button
                variant={detail.followed ? "tonal" : "primary"}
                aria-pressed={detail.followed}
                disabled={follow.isPending}
                onClick={() => follow.mutate()}
              >
                {detail.followed ? t("following") : t("follow")}
              </Button>
            )}
            {detail.is_owner && (
              <IconButton label={t("share")} variant="tonal" onClick={() => setEditOpen("visibility")}>
                <Share2 size={20} aria-hidden="true" />
              </IconButton>
            )}
            <Menu
              trigger={(props) => (
                <IconButton label={t("options")} variant="tonal" {...props}>
                  <MoreHorizontal size={20} aria-hidden="true" />
                </IconButton>
              )}
              items={menuItems}
            />
          </>
        }
      >
        {detail.description && <p className="line-clamp-3">{detail.description}</p>}
        <p>
          {detail.owner.username} · {t("trackCount", { count: detail.track_count })} ·{" "}
          {formatDuration(detail.duration_s)}
        </p>
      </DetailHeader>

      {reorder.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(reorder.error, locale)}
        </p>
      )}
      {actionError && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(actionError, locale)}
        </p>
      )}

      {entries.length > 1 && (
        <ListTools
          sort={sort.by}
          sorts={[
            { value: "custom", label: t("sortCustom") },
            { value: "added", label: t("sortAdded") },
            { value: "title", label: t("sortTitle") },
            { value: "artist", label: t("sortArtist") },
            { value: "album", label: t("sortAlbum") },
            { value: "duration", label: t("sortDuration") },
          ]}
          onSort={setBy}
        >
          {sort.by !== "custom" && <SortOrderButton kind={sortKind(sort.by)} order={sort.order} onFlip={flip} />}
        </ListTools>
      )}

      {entries.length === 0 ? (
        <p className="text-text-muted">{t("empty")}</p>
      ) : detail.can_reorder && sort.by === "custom" ? (
        <SortableTrackTable
          entries={entries}
          currentTrackId={currentTrackId}
          onPlay={playFromRow}
          onReorder={reorder.reorder}
          addedAt={addedAt}
          extraItems={extraItems}
        />
      ) : (
        <TrackTable
          tracks={tracks}
          currentTrackId={currentTrackId}
          onPlay={playFromRow}
          addedAt={addedAt}
          extraItems={extraItems}
        />
      )}

      <EditPlaylistDialog
        open={editOpen !== null}
        focus={editOpen ?? "name"}
        onClose={() => setEditOpen(null)}
        onDelete={() => {
          setEditOpen(null);
          setDeleteOpen(true);
        }}
        playlist={detail}
      />
      {forkOpen && <ForkPlaylistDialog onClose={() => setForkOpen(false)} playlist={detail} />}
      {mergeOpen && <MergePlaylistsDialog onClose={() => setMergeOpen(false)} playlist={detail} />}
      <ConfirmDialog
        open={deleteOpen}
        title={t("deleteTitle")}
        message={t("deleteMessage", { name: detail.name })}
        confirmLabel={t("delete")}
        danger
        onConfirm={() => deletePlaylist.mutate()}
        onClose={() => setDeleteOpen(false)}
      />
    </div>
  );
}