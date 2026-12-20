/** Context menu for a track row (SPEC §6.2): button and right-click, with like, edit, delete, playlists. */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Disc3,
  ExternalLink,
  Heart,
  ListEnd,
  ListPlus,
  MoreHorizontal,
  Pencil,
  SkipForward,
  Trash2,
  User,
} from "lucide-react";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { usePlayer } from "../player/store";
import type { Track } from "../lib/types";
import { IconButton } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Menu, type MenuItem } from "../ui/Menu";
import { AddToPlaylistDialog } from "./AddToPlaylistDialog";
import { EditTrackDialog } from "./EditTrackDialog";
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
    goToArtist: "Go to artist",
    goToAlbum: "Go to album",
    openOnYoutube: "Open on YouTube",
    delete: "Delete",
    deleteTitle: "Delete track",
    deleteMessage: "Really delete “{title}”?",
  },
  de: {
    options: "Titel-Optionen",
    playNext: "Nächster Titel",
    addToQueue: "Zur Warteschlange hinzufügen",
    addToPlaylist: "Zu Playlist hinzufügen",
    like: "Gefällt mir",
    unlike: "Aus den Favoriten entfernen",
    editDetails: "Details bearbeiten",
    goToArtist: "Zum Künstler",
    goToAlbum: "Zum Album",
    openOnYoutube: "Auf YouTube öffnen",
    delete: "Löschen",
    deleteTitle: "Titel löschen",
    deleteMessage: "„{title}“ wirklich löschen?",
  },
});

/** Opens the menu on mount (used for the right-click context menu, which has no visible trigger). */
function AutoOpenTrigger({ onClick }: { onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const clicked = useRef(false);
  useEffect(() => {
    if (clicked.current) return;
    clicked.current = true;
    ref.current?.click();
  });
  return (
    <button ref={ref} type="button" onClick={onClick} tabIndex={-1} aria-hidden="true" className="h-0 w-0 border-0 p-0" />
  );
}

export interface TrackMenuProps {
  track: Track;
  /** Extra items shown before the separator (task 033 adds "Remove from this playlist"). */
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
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleting = useRef(false);
  const anchorRef = useRef<HTMLDivElement>(null);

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
    {
      label: t("editDetails"),
      icon: <Pencil size={16} aria-hidden="true" />,
      onSelect: () => setEditOpen(true),
    },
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
    {
      label: t("openOnYoutube"),
      icon: <ExternalLink size={16} aria-hidden="true" />,
      onSelect: () => window.open(`https://www.youtube.com/watch?v=${track.youtube_id}`, "_blank", "noopener,noreferrer"),
    },
    ...(extraItems ?? []),
    { separator: true },
    ...(track.can_delete
      ? [
          {
            label: t("delete"),
            icon: <Trash2 size={16} aria-hidden="true" />,
            danger: true,
            onSelect: () => {
              setDeleteError(null);
              setConfirmOpen(true);
            },
          },
        ]
      : []),
  ];

  // Close the context menu when clicking outside of it or pressing Escape.
  useEffect(() => {
    if (!contextPoint) return;
    function handleMouseDown(event: MouseEvent) {
      if (!anchorRef.current?.contains(event.target as Node)) onContextClose?.();
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onContextClose?.();
    }
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [contextPoint, onContextClose]);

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
            <MoreHorizontal size={16} aria-hidden="true" />
          </IconButton>
        )}
        items={items}
      />
      {contextPoint &&
        createPortal(
          <div
            ref={anchorRef}
            className="fixed z-50"
            style={{ left: contextPoint.x, top: contextPoint.y }}
            data-testid="track-context-menu"
          >
            <Menu key={contextPoint.seq} trigger={(props) => <AutoOpenTrigger onClick={props.onClick} />} items={items} />
          </div>,
          document.body,
        )}
      <AddToPlaylistDialog open={addOpen} onClose={() => setAddOpen(false)} track={track} />
      <EditTrackDialog open={editOpen} onClose={() => setEditOpen(false)} track={track} />
      <ConfirmDialog
        open={confirmOpen}
        title={t("deleteTitle")}
        message={
          deleteError ? (
            <div className="space-y-2">
              <p>{t("deleteMessage", { title: track.title })}</p>
              <p className="text-red-400">{deleteError}</p>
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
