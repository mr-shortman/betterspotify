import { useEffect } from "react";
import { useNavigate } from "react-router";
import { looksLikeSpotifyUrl } from "../lib/spotify";
import { looksLikeYoutubeUrl } from "../lib/youtube";

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
}

/**
 * Global paste import (SPEC §6.2): pasting a YouTube or Spotify playlist link outside a text field anywhere
 * in the app opens the import page with the link. Mounted once in AppLayout.
 */
export function usePasteImport(): void {
  const navigate = useNavigate();

  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      if (isEditable(event.target)) return;
      const text = (event.clipboardData?.getData("text") ?? "").trim();
      if (!looksLikeYoutubeUrl(text) && !looksLikeSpotifyUrl(text)) return;
      navigate(`/import?url=${encodeURIComponent(text)}`);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [navigate]);
}