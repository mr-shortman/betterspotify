/** Context menu for a track row: button and right-click, with like, edit, delete, playlists. */
import { useRef, useState } from "react";
import {
  AudioLines,
  BookmarkPlus,
  CircleArrowDown,
  CircleX,
  Disc3,
  ExternalLink,
  Heart,
  Image,
  ListEnd,
  ListPlus,
  Lock,
  MoreHorizontal,
  Pencil,
  Radio,
  Replace,
  Scissors,
  SkipForward,
  Trash2,
  User,
  Users,
} from "lucide-react";
import { useNavigate } from "react-router";
import { ArtistLink } from "../artists/ArtistLink";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { queueTrack } from "../player/queueToast";
import { youtubeWatchUrl } from "../lib/spotify";
import { useConnection } from "../lib/connection";
import type { Track } from "../lib/types";
import { offlineSupported, trackSource } from "../offline/files";
import { usePlayable } from "../offline/playable";
import { useOffline } from "../offline/store";
import { disableSource, enableSource } from "../offline/sync";
import { useCanStartRadio, useKeepTrack, useStartRadio } from "../radio/actions";
import { IconButton } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { ContextMenu, Menu, type MenuItem } from "../ui/Menu";
import { useToast } from "../ui/Toast";
import { Cover } from "./Cover";
import { CoverDialog } from "./CoverDialog";
import { coverId } from "./coverId";
import { AddToPlaylistDialog } from "./AddToPlaylistDialog";
import { EditTrackDialog } from "./EditTrackDialog";
import { CutDialog } from "./CutDialog";
import { ReplaceSourceDialog } from "./ReplaceSourceDialog";
import { useDeleteTrack, useLikeTrack, useSetPrivate } from "./mutations";

const messages = defineMessages({
  en: {
    options: "Track options",
    playNext: "Play next",
    addToQueue: "Add to queue",
    addToPlaylist: "Add to playlist",
    like: "Like",
    unlike: "Remove from liked songs",
    download: "Download",
    removeDownload: "Remove download",
    downloading: "“{title}” is being downloaded. Keep the app open until it is done.",
    downloadRemoved: "“{title}” is no longer kept on this device.",
    stillDownloaded: "“{title}” stays on this device, because a downloaded playlist or album has it.",
    editDetails: "Edit details",
    changeCover: "Change cover",
    replaceSource: "Replace source",
    cut: "Cut",
    goToArtist: "Go to artist",
    goToAlbum: "Go to album",
    similar: "Sounds similar",
    radio: "Go to radio",
    keep: "Keep",
    openOnYoutube: "Open on YouTube",
    openOnSoundcloud: "Open on SoundCloud",
    makePrivate: "Make private",
    madePrivate: "Only you see and hear “{title}” now.",
    share: "Share with everyone",
    shareTitle: "Share with everyone?",
    shareMessage:
      "Everyone on this server will see and hear “{title}”. You can only take that back while nobody else has it in their liked songs or playlists.",
    shareConfirm: "Share",
    shared: "Everyone on this server sees “{title}” now.",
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
    download: "Herunterladen",
    removeDownload: "Download entfernen",
    downloading: "„{title}“ wird heruntergeladen. Lass die App offen, bis es fertig ist.",
    downloadRemoved: "„{title}“ bleibt nicht mehr auf diesem Gerät.",
    stillDownloaded: "„{title}“ bleibt auf diesem Gerät, weil eine heruntergeladene Playlist oder ein Album den Titel hat.",
    editDetails: "Angaben bearbeiten",
    changeCover: "Cover ändern",
    replaceSource: "Quelle ersetzen",
    cut: "Schneiden",
    goToArtist: "Zum Künstler",
    goToAlbum: "Zum Album",
    similar: "Klingt ähnlich",
    radio: "Zum Radio",
    keep: "Behalten",
    openOnYoutube: "Auf YouTube öffnen",
    openOnSoundcloud: "Auf SoundCloud öffnen",
    makePrivate: "Privat machen",
    madePrivate: "„{title}“ siehst und hörst jetzt nur noch du.",
    share: "Für alle freigeben",
    shareTitle: "Für alle freigeben?",
    shareMessage:
      "Alle auf diesem Server sehen und hören dann „{title}“. Zurücknehmen kannst du das nur, solange niemand sonst den Titel in Lieblingssongs oder Playlists hat.",
    shareConfirm: "Freigeben",
    shared: "„{title}“ sehen jetzt alle auf diesem Server.",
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
  const like = useLikeTrack();
  const remove = useDeleteTrack();
  const setPrivate = useSetPrivate();
  const toast = useToast((state) => state.show);
  const [shareOpen, setShareOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [coverOpen, setCoverOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [cutOpen, setCutOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleting = useRef(false);

  const ready = track.status === "ready";
  const playable = usePlayable(track);
  // Loaded by the radio: it may be gone in two days, so there is nothing to share or to download yet.
  const temporary = track.temporary === true;
  const canStartRadio = useCanStartRadio(track);
  const startRadio = useStartRadio();
  const keep = useKeepTrack();
  const online = useConnection((state) => state.online);
  const downloadKey = trackSource(track).key;
  const downloaded = useOffline((state) => state.sources.some((source) => source.key === downloadKey));
  const album = track.album;

  function changeVisibility(value: boolean) {
    setPrivate.mutate(
      { trackId: track.id, value },
      {
        onSuccess: () => toast(t(value ? "madePrivate" : "shared", { title: track.title })),
        onError: (error) => toast(errorMessage(error, locale)),
      },
    );
  }

  function toggleDownload() {
    if (!downloaded) {
      toast(t("downloading", { title: track.title }));
      void enableSource(trackSource(track));
      return;
    }
    const elsewhere = useOffline
      .getState()
      .sources.some((source) => source.key !== downloadKey && source.tracks.some(({ id }) => id === track.id));
    toast(t(elsewhere ? "stillDownloaded" : "downloadRemoved", { title: track.title }));
    void disableSource(downloadKey);
  }

  const items: MenuItem[] = [
    ...(temporary
      ? [
          {
            label: t("keep"),
            icon: <BookmarkPlus size={16} aria-hidden="true" />,
            onSelect: () => keep.mutate(track),
            disabled: !online,
          },
        ]
      : []),
    {
      label: t("playNext"),
      icon: <SkipForward size={16} aria-hidden="true" />,
      onSelect: () => queueTrack(track, "playNext"),
      disabled: !playable,
    },
    {
      label: t("addToQueue"),
      icon: <ListEnd size={16} aria-hidden="true" />,
      onSelect: () => queueTrack(track, "addToQueue"),
      disabled: !playable,
    },
    {
      label: t("addToPlaylist"),
      icon: <ListPlus size={16} aria-hidden="true" />,
      onSelect: () => setAddOpen(true),
      disabled: !online,
    },
    {
      label: track.liked ? t("unlike") : t("like"),
      icon: <Heart size={16} fill={track.liked ? "currentColor" : "none"} aria-hidden="true" />,
      onSelect: () => like.mutate(track),
      disabled: !online,
    },
    ...(offlineSupported() && !temporary
      ? [
          {
            label: t(downloaded ? "removeDownload" : "download"),
            icon: downloaded ? <CircleX size={16} aria-hidden="true" /> : <CircleArrowDown size={16} aria-hidden="true" />,
            onSelect: toggleDownload,
            disabled: !downloaded && (!online || !ready),
          },
        ]
      : []),
    { separator: true },
    {
      label: t("goToArtist"),
      icon: <User size={16} aria-hidden="true" />,
      onSelect: () => navigate(`/artists/${track.artist.id}`),
    },
    ...(album && !temporary
      ? [
          {
            label: t("goToAlbum"),
            icon: <Disc3 size={16} aria-hidden="true" />,
            onSelect: () => navigate(`/albums/${album.id}`),
          },
        ]
      : []),
    {
      label: t("radio"),
      icon: <Radio size={16} aria-hidden="true" />,
      onSelect: () => startRadio(track),
      disabled: !canStartRadio,
    },
    {
      label: t("similar"),
      icon: <AudioLines size={16} aria-hidden="true" />,
      onSelect: () => navigate(`/tracks/${track.id}/similar`),
      disabled: !online || !ready,
    },
    { separator: true },
    {
      label: t("editDetails"),
      icon: <Pencil size={16} aria-hidden="true" />,
      onSelect: () => setEditOpen(true),
      disabled: !online,
    },
    {
      label: t("changeCover"),
      icon: <Image size={16} aria-hidden="true" />,
      onSelect: () => setCoverOpen(true),
      disabled: !online,
    },
    {
      label: t("replaceSource"),
      icon: <Replace size={16} aria-hidden="true" />,
      onSelect: () => setReplaceOpen(true),
      disabled: !online || track.status === "downloading" || track.status === "processing",
    },
    {
      label: t("cut"),
      icon: <Scissors size={16} aria-hidden="true" />,
      onSelect: () => setCutOpen(true),
      disabled: !online || !ready,
    },
    ...((track.private || track.can_make_private) && !temporary
      ? [
          {
            label: track.private ? t("share") : t("makePrivate"),
            icon: track.private ? <Users size={16} aria-hidden="true" /> : <Lock size={16} aria-hidden="true" />,
            onSelect: () => (track.private ? setShareOpen(true) : changeVisibility(true)),
            disabled: !online || (!ready && track.status !== "failed") || setPrivate.isPending,
          },
        ]
      : []),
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
            disabled: !online,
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
            disabled: !online,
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
      <Cover id={coverId(track)} size={120} className="size-12 shrink-0" />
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
      <CoverDialog open={coverOpen} onClose={() => setCoverOpen(false)} track={track} />
      <ReplaceSourceDialog open={replaceOpen} onClose={() => setReplaceOpen(false)} track={track} />
      <CutDialog open={cutOpen} onClose={() => setCutOpen(false)} track={track} />
      <ConfirmDialog
        open={shareOpen}
        title={t("shareTitle")}
        message={t("shareMessage", { title: track.title })}
        confirmLabel={t("shareConfirm")}
        onConfirm={() => changeVisibility(false)}
        onClose={() => setShareOpen(false)}
      />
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
