import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Search } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatBytes, formatDuration } from "../lib/format";
import type { AudioDetails, Recording, Track } from "../lib/types";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { invalidateTrackCaches } from "./mutations";

const messages = defineMessages({
  en: {
    source: "Source · {format}",
    unknown: "Original quality unknown",
    lossless: "Lossless",
    channels: "{count} channels",
    fallback: "Compatibility stream · {format}",
    available: "FLAC streaming available",
    identify: "Find recording",
    hint: "Search sends the ISRC or song title and artist to MusicBrainz. Pick the matching version to link it.",
    unlinked: "Remove link",
    open: "View recording",
    choose: "Link",
    empty: "No matching recordings found.",
    saved: "Recording updated",
  },
  de: {
    source: "Quelle · {format}",
    unknown: "Originalqualität unbekannt",
    lossless: "Verlustfrei",
    channels: "{count} Kanäle",
    fallback: "Kompatibler Stream · {format}",
    available: "FLAC-Stream verfügbar",
    identify: "Aufnahme suchen",
    hint: "Die Suche sendet den ISRC oder Titel und Künstler an MusicBrainz. Wähle die passende Aufnahme zum Verknüpfen.",
    unlinked: "Verknüpfung lösen",
    open: "Aufnahme ansehen",
    choose: "Verknüpfen",
    empty: "Keine passenden Aufnahmen gefunden.",
    saved: "Aufnahme aktualisiert",
  },
});

export function AudioQuality({ audio, detail = false, compact = false }: {
  audio: AudioDetails;
  detail?: boolean;
  compact?: boolean;
}) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const original = audio.source_audio;
  const stream = [audio.stream_codec?.toUpperCase(), audio.stream_bitrate_kbps && audio.stream_bitrate_kbps + " kbps"]
    .filter(Boolean).join(" ");
  const info = original ? [
    !compact && original.lossless && t("lossless"),
    original.codec.toUpperCase(),
    original.bit_depth && original.bit_depth + " bit",
    original.sample_rate && (original.sample_rate / 1000).toLocaleString(locale) + " kHz",
    (!compact || !original.lossless) && original.bitrate_kbps && original.bitrate_kbps + " kbps",
    detail && original.channels && (original.channels === 1 ? "Mono" : original.channels === 2 ? "Stereo" :
      t("channels", { count: original.channels })),
    detail && formatBytes(original.size_bytes),
  ].filter(Boolean).join(" · ") : t("unknown");
  if (compact) {
    return <p className="mt-1 truncate text-sm text-text-muted tabular-nums">{original ? t("source", { format: info }) : info}</p>;
  }
  return (
    <div className="text-sm text-text-muted tabular-nums">
      <p className={original?.lossless ? "text-accent" : undefined}>{info}</p>
      {detail && stream && original?.flac && <p>{t("available")}</p>}
      {stream && (detail || !original) && <p>{t("fallback", { format: stream })}</p>}
    </div>
  );
}

export function RecordingPicker({ track }: { track: Track }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const client = useQueryClient();
  const toast = useToast((state) => state.show);
  const path = "/api/quality/" + track.id;
  const search = useMutation({ mutationFn: () => api.post<Recording[]>(path + "/identify") });
  const choose = useMutation({
    mutationFn: (id: string | null) => api.post<Track>(path + "/recording", {
      version: track.youtube_id, recording_id: id,
    }),
    onSuccess: () => {
      search.reset();
      toast(t("saved"));
      invalidateTrackCaches(client, track.id);
      void client.invalidateQueries({ queryKey: ["uploads"] });
    },
  });
  const recordingId = choose.data ? choose.data.recording_id : track.recording_id;
  const error = search.error ?? choose.error;
  return (
    <div className="space-y-2 rounded-2xl bg-surface-raised p-3">
      <p className="font-semibold">MusicBrainz {track.isrc && <span className="text-sm font-normal">· {track.isrc}</span>}</p>
      {recordingId && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <a className="flex items-center gap-1 text-accent underline" target="_blank" rel="noreferrer"
            href={"https://musicbrainz.org/recording/" + recordingId}>
            {t("open")} <ExternalLink size={14} aria-hidden="true" />
          </a>
          <Button size="sm" variant="ghost" disabled={choose.isPending} onClick={() => choose.mutate(null)}>
            {t("unlinked")}
          </Button>
        </div>
      )}
      <p className="text-sm text-text-muted">{t("hint")}</p>
      <Button size="sm" variant="tonal" disabled={search.isPending || choose.isPending} onClick={() => search.mutate()}>
        <Search size={16} aria-hidden="true" /> {t("identify")}
      </Button>
      {search.data?.length === 0 && <p className="text-sm">{t("empty")}</p>}
      {search.data?.map((row) => (
        <div key={row.id} className="flex items-center gap-2 rounded-xl bg-surface p-3 text-sm">
          <div className="min-w-0 flex-1 wrap-anywhere">
            <p className="font-semibold">{row.title} {row.duration_ms && formatDuration(row.duration_ms / 1000)}</p>
            <p className="text-text-muted">{[row.artist, row.album, row.disambiguation].filter(Boolean).join(" · ")}</p>
          </div>
          <Button size="sm" disabled={choose.isPending || recordingId === row.id} onClick={() => choose.mutate(row.id)}>
            {t("choose")}
          </Button>
        </div>
      ))}
      {error && <p role="alert" className="text-sm text-danger">{errorMessage(error, locale)}</p>}
    </div>
  );
}
