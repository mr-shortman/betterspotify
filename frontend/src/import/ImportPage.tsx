import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { looksLikeSpotifyUrl } from "../lib/spotify";
import type { JobDetail, Playlist, Preview, SpotifyImport } from "../lib/types";
import { splitLinks, youtubeMusicPath } from "../lib/youtube";
import { Button } from "../ui/Button";
import { JobList } from "./JobList";
import { PreviewCard, type PreviewCardState } from "./PreviewCard";
import { SpotifyImportList } from "./SpotifyImportList";

const messages = defineMessages({
  en: {
    title: "Import",
    linksLabel: "Links",
    linksPlaceholder: "One YouTube or Spotify playlist link per line",
    preview: "Preview",
    import: "Import",
    uploadCsv: "Upload Spotify CSV",
    csvHelp:
      "Private playlists and Liked Songs: export them as CSV (e.g. with Exportify) and upload the file.",
  },
  de: {
    title: "Importieren",
    linksLabel: "Links",
    linksPlaceholder: "Ein YouTube- oder Spotify-Playlist-Link pro Zeile",
    preview: "Vorschau",
    import: "Importieren",
    uploadCsv: "Spotify-CSV hochladen",
    csvHelp:
      "Private Playlists und Lieblingssongs: Exportiere sie als CSV (z. B. mit Exportify) und lade die Datei hoch.",
  },
});

function cardFromPreview(id: string, url: string, preview: Preview): PreviewCardState {
  if (preview.kind === "needs_choice") {
    return {
      id,
      url,
      kind: "needs_choice",
      videoId: preview.video_id,
      playlistId: preview.playlist_id,
    };
  }
  if (preview.kind === "video") {
    return {
      id,
      url,
      kind: "video",
      preview: preview.video,
      checked: true,
      title: preview.video.title,
      artist: preview.video.artist,
      playlistId: null,
    };
  }
  return { id, url, kind: "playlist", preview: preview.playlist, checked: true };
}

export function ImportPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const playlistsQuery = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  });
  const [searchParams] = useSearchParams();
  const [input, setInput] = useState("");
  const [cards, setCards] = useState<PreviewCardState[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<unknown>(null);
  const [uploadingCsv, setUploadingCsv] = useState(false);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const autoStarted = useRef(false);

  async function previewText(text: string) {
    const links = splitLinks(text);
    if (links.length === 0) {
      setCards([]);
      return;
    }
    const musicPath = links.length === 1 ? youtubeMusicPath(links[0]!) : null;
    if (musicPath !== null) {
      navigate(musicPath);
      return;
    }
    setPreviewing(true);
    setImportError(null);
    try {
      const next: PreviewCardState[] = [];
      for (const [index, url] of links.entries()) {
        const id = `${index}-${url}`;
        if (looksLikeSpotifyUrl(url)) {
          next.push({ id, url, kind: "spotify", checked: true });
          continue;
        }
        try {
          const preview = await api.post<Preview>("/api/import/preview", { url });
          next.push(cardFromPreview(id, url, preview));
        } catch (error) {
          next.push({ id, url, kind: "error", error });
        }
      }
      setCards(next);
    } finally {
      setPreviewing(false);
    }
  }

  useEffect(() => {
    const url = searchParams.get("url");
    if (!url || autoStarted.current) return;
    autoStarted.current = true;
    setInput(url);
    void previewText(url);
    // Only the initial ?url= parameter triggers a preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function updateCard(updated: PreviewCardState) {
    setCards((current) => current.map((card) => (card.id === updated.id ? updated : card)));
  }

  function removeCard(id: string) {
    setCards((current) => current.filter((card) => card.id !== id));
  }

  async function chooseMode(card: PreviewCardState, mode: "video" | "playlist") {
    if (card.kind !== "needs_choice") return;
    setPreviewing(true);
    try {
      const preview = await api.post<Preview>("/api/import/preview", { url: card.url, mode });
      setCards((current) =>
        current.map((existing) =>
          existing.id === card.id ? cardFromPreview(card.id, card.url, preview) : existing,
        ),
      );
    } catch (error) {
      setCards((current) =>
        current.map((existing) =>
          existing.id === card.id ? { id: card.id, url: card.url, kind: "error", error } : existing,
        ),
      );
    } finally {
      setPreviewing(false);
    }
  }

  async function handleImport() {
    const toImport = cards.filter(
      (
        card,
      ): card is Extract<PreviewCardState, { kind: "video" | "playlist" | "spotify" }> =>
        (card.kind === "video" || card.kind === "playlist" || card.kind === "spotify") &&
        card.checked,
    );
    if (toImport.length === 0) return;
    setImporting(true);
    setImportError(null);
    let firstError: unknown = null;
    let spotifyImportId: number | null = null;
    let spotifyCreated = 0;
    for (const card of toImport) {
      if (card.kind === "spotify") {
        try {
          const created = await api.post<SpotifyImport>("/api/spotify-imports", { url: card.url });
          spotifyCreated += 1;
          if (spotifyCreated === 1) spotifyImportId = created.id;
        } catch (error) {
          firstError = firstError ?? error;
        }
        continue;
      }
      let body: Record<string, unknown>;
      if (card.kind === "video") {
        body = { url: card.url, mode: "video" };
        if (card.title !== card.preview.title) body.title = card.title;
        if (card.artist !== card.preview.artist) body.artist = card.artist;
        if (card.playlistId !== null) body.playlist_id = card.playlistId;
      } else {
        body = { url: card.url, mode: "playlist" };
      }
      try {
        await api.post<JobDetail>("/api/import", body);
      } catch (error) {
        firstError = firstError ?? error;
      }
    }
    if (firstError !== null) {
      setImportError(firstError);
    } else {
      setInput("");
      setCards([]);
    }
    setImporting(false);
    if (firstError === null && spotifyCreated === 1 && spotifyImportId !== null) {
      navigate(`/import/spotify/${spotifyImportId}`);
    } else {
      void queryClient.invalidateQueries({ queryKey: ["spotify-imports"] });
    }
    await queryClient.invalidateQueries({ queryKey: ["jobs", "mine"] });
  }

  async function handleCsvFile(file: File) {
    setUploadingCsv(true);
    setImportError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const created = await api.post<SpotifyImport>("/api/spotify-imports/csv", form);
      void queryClient.invalidateQueries({ queryKey: ["spotify-imports"] });
      navigate(`/import/spotify/${created.id}`);
    } catch (error) {
      setImportError(error);
    } finally {
      setUploadingCsv(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <h1 className="text-2xl font-bold">{t("title")}</h1>
      <section className="space-y-3">
        <label className="block text-sm font-medium">
          <span>{t("linksLabel")}</span>
          <textarea
            className="mt-1 min-h-28 w-full rounded border border-surface-hover bg-surface-raised px-3 py-2"
            placeholder={t("linksPlaceholder")}
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => void previewText(input)} disabled={previewing}>
            {t("preview")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleImport()}
            disabled={importing || cards.length === 0}
          >
            {t("import")}
          </Button>
          <Button
            variant="secondary"
            onClick={() => csvInputRef.current?.click()}
            disabled={uploadingCsv}
          >
            {t("uploadCsv")}
          </Button>
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            aria-label={t("uploadCsv")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void handleCsvFile(file);
            }}
          />
        </div>
        {importError !== null && (
          <p className="text-sm text-red-400" role="alert">
            {errorMessage(importError, locale)}
          </p>
        )}
        <p className="text-xs text-text-muted">{t("csvHelp")}</p>
        <div className="space-y-3">
          {cards.map((card) => (
            <PreviewCard
              key={card.id}
              card={card}
              onChange={updateCard}
              onRemove={removeCard}
              onChoose={(target, mode) => void chooseMode(target, mode)}
              playlists={playlistsQuery.data}
            />
          ))}
        </div>
      </section>
      <SpotifyImportList />
      <JobList scope="mine" />
    </div>
  );
}
