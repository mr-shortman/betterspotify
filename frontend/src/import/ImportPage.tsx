import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { JobDetail, Playlist, Preview } from "../lib/types";
import { splitLinks } from "../lib/youtube";
import { Button } from "../ui/Button";
import { JobList } from "./JobList";
import { PreviewCard, type PreviewCardState } from "./PreviewCard";

const messages = defineMessages({
  en: {
    title: "Import",
    linksLabel: "Links",
    linksPlaceholder: "One YouTube link per line",
    preview: "Preview",
    import: "Import",
  },
  de: {
    title: "Importieren",
    linksLabel: "Links",
    linksPlaceholder: "Ein YouTube-Link pro Zeile",
    preview: "Vorschau",
    import: "Importieren",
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
  const autoStarted = useRef(false);

  async function previewText(text: string) {
    const links = splitLinks(text);
    if (links.length === 0) {
      setCards([]);
      return;
    }
    setPreviewing(true);
    setImportError(null);
    try {
      const next: PreviewCardState[] = [];
      for (const [index, url] of links.entries()) {
        const id = `${index}-${url}`;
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
      (card): card is Extract<PreviewCardState, { kind: "video" | "playlist" }> =>
        (card.kind === "video" || card.kind === "playlist") && card.checked,
    );
    if (toImport.length === 0) return;
    setImporting(true);
    setImportError(null);
    let firstError: unknown = null;
    for (const card of toImport) {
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
    await queryClient.invalidateQueries({ queryKey: ["jobs", "mine"] });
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
        </div>
        {importError !== null && (
          <p className="text-sm text-red-400" role="alert">
            {errorMessage(importError, locale)}
          </p>
        )}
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
      <JobList scope="mine" />
    </div>
  );
}
