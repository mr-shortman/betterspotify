/** Context menu for a track row (SPEC §6.2): button and right-click, with like, edit, delete, playlists. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Disc3,
  ExternalLink,
  Heart,
  ListEnd,
  ListPlus,
  MoreHorizontal,
  Pencil,
  Replace,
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
import { Cover } from "./Cover";
import { AddToPlaylistDialog } from "./AddToPlaylistDialog";
import { EditTrackDialog } from "./EditTrackDialog";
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
    goToArtist: "Zum Künstler",
    goToAlbum: "Zum Album",
    openOnYoutube: "Auf YouTube öffnen",
    openOnSoundcloud: "Auf SoundCloud öffnen",
    delete: "Löschen",
    deleteTitle: "Titel löschen",
    deleteMessage: "„{title}“ wirklich löschen?",
  },
});

/** Opens the menu on mount (used for the right-click context menu, which has no visible trigger). */
function AutoOpenTrigger({ onClick, onOpened }: { onClick: () => void; onOpened: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const clicked = useRef(false);
  useEffect(() => {
    if (clicked.current) return;
    clicked.current = true;
    ref.current?.click();
    onOpened();
  });
  return (
    <button ref={ref} type="button" onClick={onClick} tabIndex={-1} aria-hidden="true" className="h-0 w-0 border-0 p-0" />
  );
}

const VIEWPORT_MARGIN = 8;
const FALLBACK_MENU_WIDTH = 288;
const MENU_ITEM_HEIGHT = 44;
const MENU_SEPARATOR_HEIGHT = 13;
const MENU_VERTICAL_PADDING = 16;

function estimateMenuSize(items: MenuItem[]): { width: number; height: number } {
  const height = items.reduce(
    (sum, item) => sum + ("separator" in item ? MENU_SEPARATOR_HEIGHT : MENU_ITEM_HEIGHT),
    MENU_VERTICAL_PADDING,
  );
  return { width: FALLBACK_MENU_WIDTH, height };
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
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleting = useRef(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const [measuredSize, setMeasuredSize] = useState<{ width: number; height: number } | null>(null);
  const [openTick, setOpenTick] = useState(0);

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
    ...(track.uploaded
      ? []
      : [
          {
            label: track.soundcloud_url ? t("openOnSoundcloud") : t("openOnYoutube"),
            icon: <ExternalLink size={16} aria-hidden="true" />,
            onSelect: () =>
              window.open(
                track.soundcloud_url ?? `https://www.youtube.com/watch?v=${track.youtube_id}`,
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
        <div className="truncate text-sm text-text-muted">{track.artist.name}</div>
      </div>
    </div>
  );

  useLayoutEffect(() => {
    if (!contextPoint) {
      setMeasuredSize(null);
      return;
    }
    const menu = anchorRef.current?.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    const availableWidth = Math.max(0, window.innerWidth - VIEWPORT_MARGIN * 2);
    if (rect.width > availableWidth) menu.style.maxWidth = `${availableWidth}px`;
    const width = Math.min(rect.width || menu.offsetWidth, availableWidth);
    const height = rect.height || menu.offsetHeight;
    if (width <= 0 || height <= 0) return;
    if (measuredSize?.width === width && measuredSize?.height === height) return;
    setMeasuredSize({ width, height });
  }, [contextPoint, openTick, measuredSize]);

  const fallbackSize = estimateMenuSize(items);
  const menuWidth = measuredSize?.width ?? fallbackSize.width;
  const menuHeight = measuredSize?.height ?? fallbackSize.height;
  const viewportWidth = typeof window === "undefined" ? 0 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 0 : window.innerHeight;
  const minLeft = VIEWPORT_MARGIN + menuWidth;
  const maxLeft = Math.max(minLeft, viewportWidth - VIEWPORT_MARGIN);
  const clampedLeft = contextPoint
    ? Math.min(Math.max(contextPoint.x, minLeft), maxLeft)
    : 0;
  const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - menuHeight - VIEWPORT_MARGIN);
  const clampedTop = contextPoint
    ? Math.min(Math.max(contextPoint.y, VIEWPORT_MARGIN), maxTop)
    : 0;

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
            <MoreHorizontal size={20} aria-hidden="true" />
          </IconButton>
        )}
        items={items}
        header={header}
      />
      {contextPoint &&
        createPortal(
          <div
            ref={anchorRef}
            className="fixed z-50"
            style={{ left: clampedLeft, top: clampedTop }}
            data-testid="track-context-menu"
          >
            <Menu
              key={contextPoint.seq}
              trigger={(props) => (
                <AutoOpenTrigger onClick={props.onClick} onOpened={() => setOpenTick((tick) => tick + 1)} />
              )}
              items={items}
              header={header}
            />
          </div>,
          document.body,
        )}
      <AddToPlaylistDialog open={addOpen} onClose={() => setAddOpen(false)} track={track} />
      <EditTrackDialog open={editOpen} onClose={() => setEditOpen(false)} track={track} />
      <ReplaceSourceDialog open={replaceOpen} onClose={() => setReplaceOpen(false)} track={track} />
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
