/** Playlist page (task 033): cover, info and track list; owners edit, delete and reorder, others can follow. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { ListX, Pencil, Share2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { PlaylistDetail, Track } from "../lib/types";
import { PlayActions } from "../player/PlayActions";
import { currentTrack, usePlayer } from "../player/store";
import { DownloadButton } from "../offline/DownloadButton";
import { Button, IconButton } from "../ui/Button";
import { DetailHeader } from "../ui/DetailHeader";
import { ConfirmDialog } from "../ui/Dialog";
import type { MenuItem } from "../ui/Menu";
import { Spinner } from "../ui/Spinner";
import { EditPlaylistDialog } from "./EditPlaylistDialog";
import { PlaylistCover } from "./PlaylistCover";
import { SortableTrackTable, usePlaylistReorder } from "./SortableTrackTable";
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
  },
});

export function PlaylistPage() {
  const { id } = useParams<{ id: string }>();
  const playlistId = Number(id);
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = useState<"name" | "visibility" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  const detailQuery = useQuery({
    queryKey: ["playlist", playlistId],
    queryFn: () => api.get<PlaylistDetail>(`/api/playlists/${playlistId}`),
  });
  const detail = detailQuery.data;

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

  const entries = detail.entries;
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
              <>
                <IconButton label={t("share")} variant="tonal" onClick={() => setEditOpen("visibility")}>
                  <Share2 size={20} aria-hidden="true" />
                </IconButton>
                <IconButton label={t("edit")} variant="tonal" onClick={() => setEditOpen("name")}>
                  <Pencil size={20} aria-hidden="true" />
                </IconButton>
              </>
            )}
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

      {detail.entries.length === 0 ? (
        <p className="text-text-muted">{t("empty")}</p>
      ) : detail.can_reorder ? (
        <SortableTrackTable
          entries={entries}
          currentTrackId={currentTrackId}
          onPlay={playFromRow}
          onReorder={reorder.reorder}
          extraItems={extraItems}
        />
      ) : (
        <TrackTable
          tracks={tracks}
          currentTrackId={currentTrackId}
          onPlay={playFromRow}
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