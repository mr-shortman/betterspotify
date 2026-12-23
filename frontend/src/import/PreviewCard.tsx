import { Trash2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration } from "../lib/format";
import type { Playlist, PlaylistPreview, VideoPreview } from "../lib/types";
import { CutFields, type CutText } from "../tracks/CutFields";
import { Button, IconButton } from "../ui/Button";

const messages = defineMessages({
  en: {
    title: "Title",
    artist: "Artist",
    import: "Import",
    remove: "Remove",
    alreadyInLibrary: "Already in your library",
    videos: "{count} videos",
    truncated: "Only the first 500 videos are imported",
    needsChoice: "This link contains a video and a playlist.",
    onlyVideo: "Only this video",
    wholePlaylist: "Whole playlist",
    previewError: "Preview failed",
    addToPlaylist: "Add to playlist",
    noPlaylist: "None",
    spotifyPlaylist: "Spotify playlist",
    spotifyHint:
      "The tracks are searched on YouTube Music. You review the matches before anything is downloaded.",
  },
  de: {
    title: "Titel",
    artist: "Künstler",
    import: "Importieren",
    remove: "Entfernen",
    alreadyInLibrary: "Schon in deiner Bibliothek",
    videos: "{count} Videos",
    truncated: "Nur die ersten 500 Videos werden importiert",
    needsChoice: "Dieser Link enthält ein Video und eine Playlist.",
    onlyVideo: "Nur dieses Video",
    wholePlaylist: "Ganze Playlist",
    previewError: "Vorschau fehlgeschlagen",
    addToPlaylist: "Zu Playlist hinzufügen",
    noPlaylist: "Keine",
    spotifyPlaylist: "Spotify-Playlist",
    spotifyHint:
      "Die Titel werden auf YouTube Music gesucht. Du prüfst die Treffer, bevor etwas heruntergeladen wird.",
  },
});

export type PreviewCardState =
  | {
      id: string;
      url: string;
      kind: "video";
      preview: VideoPreview;
      checked: boolean;
      title: string;
      artist: string;
      playlistId: number | null;
      cut: CutText;
    }
  | { id: string; url: string; kind: "playlist"; preview: PlaylistPreview; checked: boolean }
  | { id: string; url: string; kind: "spotify"; checked: boolean }
  | {
      id: string;
      url: string;
      kind: "needs_choice";
      videoId: string;
      playlistId: string;
    }
  | { id: string; url: string; kind: "error"; error: unknown };

export function durationMs(preview: VideoPreview): number | null {
  return preview.duration_s === null ? null : preview.duration_s * 1000;
}

interface PreviewCardProps {
  card: PreviewCardState;
  onChange: (card: PreviewCardState) => void;
  onRemove: (id: string) => void;
  onChoose: (card: PreviewCardState, mode: "video" | "playlist") => void;
  /** Library playlists for the target-playlist select of video cards. */
  playlists?: Playlist[];
}

export function PreviewCard({ card, onChange, onRemove, onChoose, playlists }: PreviewCardProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);

  return (
    <div className="card">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {card.kind === "video" && (
            <span className="text-sm font-medium">{card.preview.title}</span>
          )}
          {card.kind === "playlist" && (
            <span className="text-sm font-medium">{card.preview.title}</span>
          )}
          {card.kind === "spotify" && (
            <span className="text-sm font-medium">{t("spotifyPlaylist")}</span>
          )}
          {card.kind === "needs_choice" && <span className="text-sm">{t("needsChoice")}</span>}
          {card.kind === "error" && (
            <span className="text-sm text-danger">{errorMessage(card.error, locale)}</span>
          )}
        </div>
        <IconButton label={t("remove")} size="sm" onClick={() => onRemove(card.id)}>
          <Trash2 size={16} aria-hidden="true" />
        </IconButton>
      </div>

      {card.kind === "video" && (
        <div className="flex flex-col gap-4 sm:flex-row">
          {card.preview.thumbnail_url ? (
            <img
              src={card.preview.thumbnail_url}
              alt=""
              className="aspect-video w-40 shrink-0 rounded-xl object-cover"
            />
          ) : (
            <div className="aspect-video w-40 shrink-0 rounded bg-surface-hover" />
          )}
          <div className="min-w-0 flex-1 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="text-text-muted">{t("title")}</span>
                <input
                  className="field mt-1.5"
                  value={card.title}
                  onChange={(event) => onChange({ ...card, title: event.target.value })}
                />
              </label>
              <label className="block text-sm">
                <span className="text-text-muted">{t("artist")}</span>
                <input
                  className="field mt-1.5"
                  value={card.artist}
                  onChange={(event) => onChange({ ...card, artist: event.target.value })}
                />
              </label>
            </div>
            <CutFields value={card.cut} onChange={(cut) => onChange({ ...card, cut })} durationMs={durationMs(card.preview)} />
            {playlists !== undefined && (
              <label className="block text-sm">
                <span className="text-text-muted">{t("addToPlaylist")}</span>
                <select
                  className="field mt-1.5"
                  value={card.playlistId === null ? "" : String(card.playlistId)}
                  onChange={(event) =>
                    onChange({ ...card, playlistId: event.target.value === "" ? null : Number(event.target.value) })
                  }
                >
                  <option value="">{t("noPlaylist")}</option>
                  {playlists
                    .filter((playlist) => playlist.can_add)
                    .map((playlist) => (
                      <option key={playlist.id} value={playlist.id}>
                        {playlist.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <div className="flex flex-wrap items-center gap-3 text-sm text-text-muted">
              <span>{formatDuration(card.preview.duration_s)}</span>
              <span>{card.preview.source_channel}</span>
              {card.preview.existing_track_id !== null && (
                <span className="rounded-full bg-accent/20 px-2.5 py-0.5 text-accent">
                  {t("alreadyInLibrary")}
                </span>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={card.checked}
                onChange={(event) => onChange({ ...card, checked: event.target.checked })}
              />
              <span>{t("import")}</span>
            </label>
          </div>
        </div>
      )}

      {card.kind === "playlist" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-sm text-text-muted">
            <span>{card.preview.channel}</span>
            <span>{t("videos", { count: card.preview.count })}</span>
          </div>
          <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
            {card.preview.entries.map((entry) => (
              <li
                key={entry.youtube_id}
                className={entry.available ? "" : "text-text-muted line-through opacity-60"}
              >
                {entry.title} · {formatDuration(entry.duration_s)}
              </li>
            ))}
          </ul>
          {card.preview.truncated && <p className="text-sm text-text-muted">{t("truncated")}</p>}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={card.checked}
              onChange={(event) => onChange({ ...card, checked: event.target.checked })}
            />
            <span>{t("import")}</span>
          </label>
        </div>
      )}

      {card.kind === "spotify" && (
        <div className="space-y-3">
          <p className="break-all text-sm text-text-muted">{card.url}</p>
          <p className="text-sm text-text-muted">{t("spotifyHint")}</p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={card.checked}
              onChange={(event) => onChange({ ...card, checked: event.target.checked })}
            />
            <span>{t("import")}</span>
          </label>
        </div>
      )}

      {card.kind === "needs_choice" && (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => onChoose(card, "video")}>
            {t("onlyVideo")}
          </Button>
          <Button size="sm" variant="primary" onClick={() => onChoose(card, "playlist")}>
            {t("wholePlaylist")}
          </Button>
        </div>
      )}
    </div>
  );
}
