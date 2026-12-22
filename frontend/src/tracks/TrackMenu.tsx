/** Context menu for a track row: button and right-click, with like, edit, delete, playlists. */
import { useRef, useState } from "react";
import {
  Disc3,
  ExternalLink,
  Heart,
  ListEnd,
  ListPlus,
  MoreHorizontal,
  Pencil,
  Replace,
  Scissors,
  SkipForward,
  Trash2,
  User,
} from "lucide-react";
import { useNavigate } from "react-router";
import { ArtistLink } from "../artists/ArtistLink";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { usePlayer } from "../player/store";
import { youtubeWatchUrl } from "../lib/spotify";
import type { Track } from "../lib/types";
import { IconButton } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { ContextMenu, Menu, type MenuItem } from "../ui/Menu";
import { Cover } from "./Cover";
import { AddToPlaylistDialog } from "./AddToPlaylistDialog";
import { EditTrackDialog } from "./EditTrackDialog";
import { CutDialog } from "./CutDialog";
import { ReplaceSourceDialog } from "./ReplaceSourceDialog";
import { useDeleteTrack, useLikeTrack } from "./mutations";

const messages = defineMessages({
  en: {
    options: "Track options",
    playNext: "Play next",
    addToQueue: "Add to queue",
    addToPlaylist: "Add to playlist",
    like: "Like",
    unlike: "Remove from liked songs",
    editDetails: "Edit details",
    replaceSource: "Replace source",
    cut: "Cut",
    goToArtist: "Go to artist",
    goToAlbum: "Go to album",
    openOnYoutube: "Open on YouTube",
    openOnSoundcloud: "Open on SoundCloud",
    delete: "Delete",
    deleteTitle: "Delete track",
    deleteMessage: "Really delete “{title}”?",
  },
  de: {
    options: "Titel-Optionen",
    playNext: "Als Nächstes spielen",
    addToQueue: "An Warteschlange anhängen",
    addToPlaylist: "Zu Playlist hinzufügen",
    like: "Gefällt mir",
    unlike: "Aus den Lieblingssongs entfernen",
    editDetails: "Angaben bearbeiten",
    replaceSource: "Quelle ersetzen",
    cut: "Schneiden",
    goToArtist: "Zum Künstler",
    goToAlbum: "Zum Album",
    openOnYoutube: "Auf YouTube öffnen",
    openOnSoundcloud: "Auf SoundCloud öffnen",
    delete: "Löschen",
    deleteTitle: "Titel löschen",
    deleteMessage: "„{title}“ wirklich löschen?",
  },
});

export interface TrackMenuProps {
  track: Track;
  /** Extra items shown before the separator (e.g. "Remove from this playlist"). */
  extraItems?: MenuItem[];
  /** Viewport position for the context menu; when set, a second menu opens automatically here. */
  contextPoint?: { x: number; y: number; seq: number } | null;
  onContextClose?: () => void;
}

export function TrackMenu({ track, extraItems, contextPoint = null, onContextClose }: TrackMenuProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const playNext = usePlayer((state) => state.playNext);
  const addToQueue = usePlayer((state) => state.addToQueue);
  const like = useLikeTrack();
  const remove = useDeleteTrack();
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [cutOpen, setCutOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleting = useRef(false);

  const ready = track.status === "ready";
  const album = track.album;

  const items: MenuItem[] = [
    {
      label: t("playNext"),
      icon: <SkipForward size={16} aria-hidden="true" />,
      onSelect: () => playNext([track]),
      disabled: !ready,
    },
    {
      label: t("addToQueue"),
      icon: <ListEnd size={16} aria-hidden="true" />,
      onSelect: () => addToQueue([track]),
      disabled: !ready,
    },
    {
      label: t("addToPlaylist"),
      icon: <ListPlus size={16} aria-hidden="true" />,
      onSelect: () => setAddOpen(true),
    },
    {
      label: track.liked ? t("unlike") : t("like"),
      icon: <Heart size={16} fill={track.liked ? "currentColor" : "none"} aria-hidden="true" />,
      onSelect: () => like.mutate(track),
    },
    { separator: true },
    {
      label: t("goToArtist"),
      icon: <User size={16} aria-hidden="true" />,
      onSelect: () => navigate(`/artists/${track.artist.id}`),
    },
    ...(album
      ? [
          {
            label: t("goToAlbum"),
            icon: <Disc3 size={16} aria-hidden="true" />,
            onSelect: () => navigate(`/albums/${album.id}`),
          },
        ]
      : []),
    { separator: true },
    {
      label: t("editDetails"),
      icon: <Pencil size={16} aria-hidden="true" />,
      onSelect: () => setEditOpen(true),
    },
    {
      label: t("replaceSource"),
      icon: <Replace size={16} aria-hidden="true" />,
      onSelect: () => setReplaceOpen(true),
      disabled: track.status === "downloading" || track.status === "processing",
    },
    {
      label: t("cut"),
      icon: <Scissors size={16} aria-hidden="true" />,
      onSelect: () => setCutOpen(true),
      disabled: !ready,
    },
    ...(track.uploaded
      ? []
      : [
          {
            label: track.soundcloud_url ? t("openOnSoundcloud") : t("openOnYoutube"),
            icon: <ExternalLink size={16} aria-hidden="true" />,
            onSelect: () =>
              window.open(
                track.soundcloud_url ?? youtubeWatchUrl(track.cut?.source_id ?? track.youtube_id),
                "_blank",
                "noopener,noreferrer",
              ),
          },
        ]),
    ...(extraItems ?? []),
    ...(track.can_delete
      ? ([
          { separator: true },
          {
            label: t("delete"),
            icon: <Trash2 size={16} aria-hidden="true" />,
            danger: true,
            onSelect: () => {
              setDeleteError(null);
              setConfirmOpen(true);
            },
          },
        ] satisfies MenuItem[])
      : []),
  ];

  const header = (
    <div className="flex items-center gap-3">
      <Cover youtubeId={track.youtube_id} hasCover={track.has_cover} size={120} className="size-12 shrink-0" />
      <div className="min-w-0">
        <div className="truncate font-semibold">{track.title}</div>
        <div className="truncate text-sm text-text-muted">
          <ArtistLink artist={track.artist} />
        </div>
      </div>
    </div>
  );

  function handleDeleteConfirm() {
    deleting.current = true;
    remove.mutate(track.id, {
      onSuccess: () => {
        deleting.current = false;
        setConfirmOpen(false);
      },
      onError: (error) => {
        deleting.current = false;
        setDeleteError(errorMessage(error, locale));
      },
    });
  }

  // ConfirmDialog closes itself after confirming; stay open while deleting or when the delete failed.
  function handleConfirmClose() {
    if (deleting.current) return;
    setDeleteError(null);
    setConfirmOpen(false);
  }

  return (
    <>
      <Menu
        trigger={(props) => (
          <IconButton label={t("options")} size="sm" {...props}>
            <MoreHorizontal size={20} aria-hidden="true" />
          </IconButton>
        )}
        items={items}
        header={header}
      />
      {contextPoint && (
        <ContextMenu
          key={contextPoint.seq}
          point={contextPoint}
          items={items}
          header={header}
          onClose={() => onContextClose?.()}
        />
      )}
      <AddToPlaylistDialog open={addOpen} onClose={() => setAddOpen(false)} track={track} />
      <EditTrackDialog open={editOpen} onClose={() => setEditOpen(false)} track={track} />
      <ReplaceSourceDialog open={replaceOpen} onClose={() => setReplaceOpen(false)} track={track} />
      <CutDialog open={cutOpen} onClose={() => setCutOpen(false)} track={track} />
      <ConfirmDialog
        open={confirmOpen}
        title={t("deleteTitle")}
        message={
          deleteError ? (
            <div className="space-y-2">
              <p>{t("deleteMessage", { title: track.title })}</p>
              <p className="text-danger">{deleteError}</p>
            </div>
          ) : (
            t("deleteMessage", { title: track.title })
          )
        }
        confirmLabel={t("delete")}
        danger
        onConfirm={handleDeleteConfirm}
        onClose={handleConfirmClose}
      />
    </>
  );
}
