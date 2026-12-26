import { useEffect } from "react";
import { useNavigate } from "react-router";
import { looksLikeMusicLink } from "../lib/links";

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
}

/**
 * Global paste import: pasting a YouTube, SoundCloud or Spotify playlist link outside a text field anywhere
 * in the app opens the import page with the link. Mounted once in AppLayout.
 */
export function usePasteImport(): void {
  const navigate = useNavigate();

  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      if (isEditable(event.target)) return;
      const text = (event.clipboardData?.getData("text") ?? "").trim();
      if (!looksLikeMusicLink(text)) return;
      navigate(`/import?url=${encodeURIComponent(text)}`);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [navigate]);
}