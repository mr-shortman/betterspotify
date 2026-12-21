/** Playlist page (task 033): cover, info and track list; owners edit, delete and reorder, others can follow. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { ListX, Play, Shuffle } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import { formatDuration } from "../lib/format";
import type { PlaylistDetail, Track } from "../lib/types";
import { matchesContext } from "../player/context";
import { currentTrack, usePlayer } from "../player/store";
import { DownloadButton } from "../offline/DownloadButton";
import { useOffline } from "../offline/store";
import { Button } from "../ui/Button";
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
    play: "Play",
    shuffle: "Shuffle",
    follow: "Follow",
    following: "Following",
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
    play: "Abspielen",
    shuffle: "Zufallswiedergabe",
    follow: "Folgen",
    following: "Gefolgt",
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
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const playContext = usePlayer((state) => state.playContext);
  const toggleShuffle = usePlayer((state) => state.toggleShuffle);
  const shuffle = usePlayer((state) => state.shuffle);
  const context = usePlayer((state) => state.context);
  const queueLength = usePlayer((state) => state.queue.length);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);
  const online = useConnection((state) => state.online);
  const available = useOffline((state) => state.available);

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
      <div className="p-4 md:p-6">
        <Spinner />
      </div>
    );
  }
  if (detailQuery.isError || !detail) {
    return (
      <div className="p-4 md:p-6">
        <p className="text-sm text-red-400">{errorMessage(detailQuery.error, locale)}</p>
      </div>
    );
  }

  const entries = detail.entries;
  const tracks = entries.map((entry) => entry.track);
  const actionError = removeEntry.error ?? follow.error ?? deletePlaylist.error;
  const visibilityLabel =
    detail.visibility === "private" ? t("private") : detail.visibility === "shared" ? t("shared") : t("collaborative");

  function playPlaylist() {
    playContext(tracks, 0, { type: "playlist", id: playlistId });
  }

  function isTrackPlayable(track: Track): boolean {
    return track.status === "ready" && (online || available.has(track.youtube_id));
  }

  function shufflePlay() {
    const playable = tracks.filter(isTrackPlayable);
    if (playable.length === 0) return;
    playContext(playable, Math.floor(Math.random() * playable.length), { type: "playlist", id: playlistId });
    toggleShuffle();
  }

  const contextMatches = matchesContext(context, "playlist", playlistId) && queueLength > 0;
  const shuffleActive = shuffle && contextMatches;

  function onShuffle() {
    if (contextMatches) toggleShuffle();
    else shufflePlay();
  }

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
    <div className="space-y-6 p-4 md:p-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end">
        <PlaylistCover playlist={detail} size={200} />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-xs uppercase tracking-wide text-text-muted">
            {t("playlistLabel")} · {visibilityLabel}
          </p>
          <h1 className="truncate text-3xl font-bold">{detail.name}</h1>
          {detail.description && <p className="text-sm text-text-muted">{detail.description}</p>}
          <p className="text-sm text-text-muted">
            {detail.owner.username} · {t("trackCount", { count: detail.track_count })} ·{" "}
            {formatDuration(detail.duration_s)}
          </p>
          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              variant="primary"
              disabled={!tracks.some(isTrackPlayable)}
              onClick={playPlaylist}
            >
              <Play size={16} aria-hidden="true" />
              {t("play")}
            </Button>
            <Button
              variant="secondary"
              aria-pressed={shuffleActive}
              className={shuffleActive ? "text-accent" : ""}
              disabled={!tracks.some(isTrackPlayable)}
              onClick={onShuffle}
            >
              <Shuffle size={16} aria-hidden="true" />
              {t("shuffle")}
            </Button>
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
                variant={detail.followed ? "secondary" : "primary"}
                aria-pressed={detail.followed}
                disabled={follow.isPending}
                onClick={() => follow.mutate()}
              >
                {detail.followed ? t("following") : t("follow")}
              </Button>
            )}
            {detail.is_owner && (
              <>
                <Button variant="secondary" onClick={() => setEditOpen(true)}>
                  {t("edit")}
                </Button>
                <Button variant="danger" onClick={() => setDeleteOpen(true)}>
                  {t("delete")}
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      {reorder.error && (
        <p role="alert" className="text-sm text-red-400">
          {errorMessage(reorder.error, locale)}
        </p>
      )}
      {actionError && (
        <p role="alert" className="text-sm text-red-400">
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

      <EditPlaylistDialog open={editOpen} onClose={() => setEditOpen(false)} playlist={detail} />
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