/** The right-click menu of a playlist, wherever a list links to one. */
import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BookmarkMinus, BookmarkPlus, GitFork, ListEnd, Merge, Pencil, Play, Share2, Trash2 } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import type { Playlist, PlaylistDetail, Track } from "../lib/types";
import { isPlayable } from "../offline/playable";
import { usePlayer } from "../player/store";
import { ConfirmDialog } from "../ui/Dialog";
import { ContextMenu, type MenuItem, type MenuPoint } from "../ui/Menu";
import { useToast } from "../ui/Toast";
import { EditPlaylistDialog } from "./EditPlaylistDialog";
import { ForkPlaylistDialog } from "./ForkPlaylistDialog";
import { MergePlaylistsDialog } from "./MergePlaylistsDialog";
import { useDeletePlaylist, useFollowPlaylist } from "./mutations";
import { PlaylistCover } from "./PlaylistCover";
import { sortEntries, usePlaylistSort } from "./playlistOrder";

const messages = defineMessages({
  en: {
    play: "Play",
    addToQueue: "Add to queue",
    addToParty: "Add to party",
    queued: "Added “{name}” to the queue",
    nothingToPlay: "“{name}” has no tracks that can be played.",
    edit: "Edit",
    share: "Share",
    follow: "Follow",
    unfollow: "Unfollow",
    fork: "Fork playlist",
    merge: "Merge playlists",
    delete: "Delete",
    deleteTitle: "Delete playlist",
    deleteMessage: "Really delete “{name}”? Its tracks stay in the library.",
  },
  de: {
    play: "Abspielen",
    addToQueue: "An Warteschlange anhängen",
    addToParty: "Zur Party hinzufügen",
    queued: "„{name}“ zur Warteschlange hinzugefügt",
    nothingToPlay: "„{name}“ hat keine abspielbaren Titel.",
    edit: "Bearbeiten",
    share: "Teilen",
    follow: "Folgen",
    unfollow: "Nicht mehr folgen",
    fork: "Playlist forken",
    merge: "Playlists zusammenfügen",
    delete: "Löschen",
    deleteTitle: "Playlist löschen",
    deleteMessage: "„{name}“ wirklich löschen? Die Titel bleiben in der Bibliothek.",
  },
});

type Opening = MenuPoint & { seq: number };

/** `onContextMenu` belongs on the link and not around `menu`: clicks in its dialogs would open it again. */
export function usePlaylistMenu(playlist: Playlist): {
  onContextMenu: (event: ReactMouseEvent) => void;
  menu: ReactNode;
} {
  const [used, setUsed] = useState(false);
  const [point, setPoint] = useState<Opening | null>(null);
  return {
    onContextMenu: (event) => {
      event.preventDefault();
      const { clientX: x, clientY: y } = event;
      setUsed(true);
      setPoint((before) => ({ x, y, seq: (before?.seq ?? 0) + 1 }));
    },
    // Stays after the menu closed, because its dialogs are open then.
    menu: used && <PlaylistMenu playlist={playlist} point={point} onClose={() => setPoint(null)} />,
  };
}

interface PlaylistMenuProps {
  playlist: Playlist;
  point: Opening | null;
  onClose: () => void;
}

function PlaylistMenu({ playlist, point, onClose }: PlaylistMenuProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const toast = useToast((state) => state.show);
  const online = useConnection((state) => state.online);
  const party = usePlayer((state) => state.role === "party");
  const { sort } = usePlaylistSort(playlist.id);
  const follow = useFollowPlaylist();
  const remove = useDeletePlaylist();
  const [dialog, setDialog] = useState<"name" | "visibility" | "fork" | "merge" | "delete" | null>(null);
  const closeDialog = () => setDialog(null);
  const showError = (error: unknown) => toast(errorMessage(error, locale));

  /** A list only knows how many tracks a playlist has. */
  async function withTracks(run: (tracks: Track[]) => void) {
    try {
      const { entries } = await queryClient.fetchQuery({
        queryKey: ["playlist", playlist.id],
        queryFn: () => api.get<PlaylistDetail>(`/api/playlists/${playlist.id}`),
      });
      const tracks = sortEntries(entries, sort).map((entry) => entry.track);
      if (tracks.some(isPlayable)) run(tracks);
      else toast(t("nothingToPlay", { name: playlist.name }));
    } catch (error) {
      showError(error);
    }
  }

  function play() {
    void withTracks((tracks) =>
      usePlayer.getState().playContext(tracks, 0, { type: "playlist", id: playlist.id }),
    );
  }

  function addToQueue() {
    void withTracks((tracks) => {
      usePlayer.getState().addToQueue(tracks.filter(isPlayable));
      // A party answers itself, as in `queueTrack`.
      if (!party) toast(t("queued", { name: playlist.name }));
    });
  }

  function deletePlaylist() {
    remove.mutate(playlist.id, {
      onSuccess: () => {
        if (pathname === `/playlists/${playlist.id}`) navigate("/library");
      },
      onError: showError,
    });
  }

  const empty = playlist.track_count === 0;
  const items: MenuItem[] = [
    ...(party
      ? []
      : [{ label: t("play"), icon: <Play size={16} aria-hidden="true" />, onSelect: play, disabled: empty }]),
    {
      label: t(party ? "addToParty" : "addToQueue"),
      icon: <ListEnd size={16} aria-hidden="true" />,
      onSelect: addToQueue,
      disabled: empty,
    },
    { separator: true },
    ...(playlist.is_owner
      ? [
          {
            label: t("edit"),
            icon: <Pencil size={16} aria-hidden="true" />,
            onSelect: () => setDialog("name"),
            disabled: !online,
          },
          {
            label: t("share"),
            icon: <Share2 size={16} aria-hidden="true" />,
            onSelect: () => setDialog("visibility"),
            disabled: !online,
          },
        ]
      : [
          {
            label: t(playlist.followed ? "unfollow" : "follow"),
            icon: playlist.followed ? (
              <BookmarkMinus size={16} aria-hidden="true" />
            ) : (
              <BookmarkPlus size={16} aria-hidden="true" />
            ),
            onSelect: () => follow.mutate(playlist, { onError: showError }),
            disabled: !online,
          },
        ]),
    {
      label: t("fork"),
      icon: <GitFork size={16} aria-hidden="true" />,
      onSelect: () => setDialog("fork"),
      disabled: !online,
    },
    {
      label: t("merge"),
      icon: <Merge size={16} aria-hidden="true" />,
      onSelect: () => setDialog("merge"),
      disabled: !online,
    },
    ...(playlist.is_owner
      ? ([
          { separator: true },
          {
            label: t("delete"),
            icon: <Trash2 size={16} aria-hidden="true" />,
            danger: true,
            onSelect: () => setDialog("delete"),
            disabled: !online,
          },
        ] satisfies MenuItem[])
      : []),
  ];

  return (
    <>
      {point && (
        <ContextMenu
          key={point.seq}
          point={point}
          items={items}
          header={
            <div className="flex items-center gap-3">
              <PlaylistCover playlist={playlist} size={120} className="size-12 shrink-0 rounded-lg" />
              <div className="min-w-0 truncate font-semibold">{playlist.name}</div>
            </div>
          }
          onClose={onClose}
        />
      )}
      <EditPlaylistDialog
        open={dialog === "name" || dialog === "visibility"}
        focus={dialog === "visibility" ? "visibility" : "name"}
        onClose={closeDialog}
        onDelete={() => setDialog("delete")}
        playlist={playlist}
      />
      {dialog === "fork" && <ForkPlaylistDialog onClose={closeDialog} playlist={playlist} />}
      {dialog === "merge" && <MergePlaylistsDialog onClose={closeDialog} playlist={playlist} />}
      <ConfirmDialog
        open={dialog === "delete"}
        title={t("deleteTitle")}
        message={t("deleteMessage", { name: playlist.name })}
        confirmLabel={t("delete")}
        danger
        onConfirm={deletePlaylist}
        onClose={closeDialog}
      />
    </>
  );
}
