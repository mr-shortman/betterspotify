/** Music dropped anywhere on the app is uploaded (SPEC §3.10). Mounted once in AppLayout. */
import { useCallback, useEffect } from "react";
import { useNavigate } from "react-router";
import { defineMessages, useT } from "../i18n";
import { useToast } from "../ui/Toast";
import { droppedFiles, isAudioFile } from "./audioFiles";
import { useUploader } from "./uploader";

const messages = defineMessages({
  en: { noAudio: "No audio files found" },
  de: { noAudio: "Keine Audiodateien gefunden" },
});

/** Uploads the music among the files, or says that there is none. */
export function useAddFiles(): (files: File[]) => boolean {
  const t = useT(messages);
  const show = useToast((state) => state.show);
  const noAudio = t("noAudio");
  return useCallback(
    (files) => {
      const music = files.filter(isAudioFile);
      if (music.length === 0) show(noAudio);
      useUploader.getState().add(music);
      return music.length > 0;
    },
    [noAudio, show],
  );
}

export function useDropImport(): void {
  const navigate = useNavigate();
  const addFiles = useAddFiles();

  useEffect(() => {
    function hasFiles(event: DragEvent): boolean {
      // A file field takes files itself; a cover dragged inside the app is also a "file", but one with a link.
      if (event.target instanceof HTMLInputElement) return false;
      const types = event.dataTransfer?.types ?? [];
      return types.includes("Files") && !types.includes("text/uri-list");
    }
    // Without this the browser would leave the app and open the file.
    function onDragOver(event: DragEvent) {
      if (hasFiles(event)) event.preventDefault();
    }
    function onDrop(event: DragEvent) {
      if (!hasFiles(event) || event.dataTransfer === null) return;
      event.preventDefault();
      void droppedFiles(event.dataTransfer).then((files) => {
        if (addFiles(files)) navigate("/import/files");
      });
    }
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [navigate, addFiles]);
}
