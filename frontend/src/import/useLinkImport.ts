/** Previews and imports pasted links: used by the search field and by the Downloads page. */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api } from "../lib/api";
import { looksLikeSpotifyUrl } from "../lib/spotify";
import type { JobDetail, Preview, SpotifyImport } from "../lib/types";
import { splitLinks, youtubeMusicPath } from "../lib/youtube";
import { NO_CUT, isWhole, readCut } from "../tracks/CutFields";
import { durationMs, type PreviewCardState } from "./PreviewCard";
import { usePrivateImport } from "./PrivateSwitch";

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
      cut: NO_CUT,
    };
  }
  return { id, url, kind: "playlist", preview: preview.playlist, checked: true };
}

export function useLinkImport(onImported: () => void) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isPrivate = usePrivateImport();
  const [cards, setCards] = useState<PreviewCardState[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setImportError] = useState<unknown>(null);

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
        body = { url: card.url, mode: "video", private: isPrivate };
        if (card.title !== card.preview.title) body.title = card.title;
        if (card.artist !== card.preview.artist) body.artist = card.artist;
        const cut = readCut(card.cut, durationMs(card.preview));
        if (cut !== null && !isWhole(cut)) body.cut = cut;
        if (card.playlistId !== null) body.playlist_id = card.playlistId;
      } else {
        body = { url: card.url, mode: "playlist", private: isPrivate };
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
      setCards([]);
      onImported();
    }
    setImporting(false);
    if (firstError === null && spotifyCreated === 1 && spotifyImportId !== null) {
      navigate(`/import/spotify/${spotifyImportId}`);
    } else {
      void queryClient.invalidateQueries({ queryKey: ["spotify-imports"] });
    }
    await queryClient.invalidateQueries({ queryKey: ["jobs", "mine"] });
  }

  return {
    cards,
    previewing,
    importing,
    error,
    previewText,
    updateCard,
    removeCard,
    chooseMode,
    importChecked: handleImport,
  };
}
