import { useEffect } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { checkConnection } from "../lib/connection";
import type { ServerEvent } from "../lib/types";
import { usePlayer } from "../player/store";
import { applyServerEvent } from "./applyServerEvent";

const BATCH_MS = 500;

function matchesPrefix(queryKey: QueryKey, prefix: QueryKey): boolean {
  return prefix.every((part, index) => queryKey[index] === part);
}

export function useServerEvents() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const source = new EventSource("/api/events");
    let errorCount = 0;
    let pending = new Map<string, QueryKey>();
    let timer: ReturnType<typeof setTimeout> | null = null;

    function scheduleInvalidate(keys: QueryKey[]) {
      for (const key of keys) pending.set(JSON.stringify(key), key);
      if (timer !== null) return;
      timer = setTimeout(() => {
        const keysToInvalidate = [...pending.values()];
        pending = new Map();
        timer = null;
        void queryClient.invalidateQueries({
          predicate: (query) =>
            keysToInvalidate.some((prefix) => matchesPrefix(query.queryKey, prefix)),
          refetchType: "active",
        });
      }, BATCH_MS);
    }

    function listener(type: ServerEvent["type"]) {
      return (message: Event) => {
        errorCount = 0;
        if (!(message instanceof MessageEvent)) return;
        let data: unknown;
        try {
          data = JSON.parse(String(message.data));
        } catch {
          return;
        }
        applyServerEvent(queryClient, { type, data } as ServerEvent, scheduleInvalidate);
      };
    }

    const onJob = listener("job");
    const onJobItem = listener("job_item");
    const onSpotifyImport = listener("spotify_import");
    const onSpotifyImportTrack = listener("spotify_import_track");

    function onTrack(message: Event) {
      errorCount = 0;
      if (!(message instanceof MessageEvent)) return;
      let data: unknown;
      try {
        data = JSON.parse(String(message.data));
      } catch {
        return;
      }
      applyServerEvent(queryClient, { type: "track", data } as ServerEvent, scheduleInvalidate);
      const track = data as { id?: unknown; status?: unknown; youtube_id?: unknown };
      if (track.status === "deleted" && typeof track.id === "number") {
        usePlayer.getState().removeTrackEverywhere(track.id);
      } else if (
        track.status === "ready" &&
        typeof track.id === "number" &&
        typeof track.youtube_id === "string"
      ) {
        usePlayer.getState().updateSource(track.id, track.youtube_id);
      }
    }

    function onError() {
      void checkConnection();
      errorCount += 1;
      if (errorCount >= 3) {
        errorCount = 0;
        void queryClient.invalidateQueries({ queryKey: ["me"] });
      }
    }

    source.addEventListener("job", onJob);
    source.addEventListener("job_item", onJobItem);
    source.addEventListener("spotify_import", onSpotifyImport);
    source.addEventListener("spotify_import_track", onSpotifyImportTrack);
    source.addEventListener("track", onTrack);
    source.addEventListener("error", onError);

    return () => {
      source.removeEventListener("job", onJob);
      source.removeEventListener("job_item", onJobItem);
      source.removeEventListener("spotify_import", onSpotifyImport);
      source.removeEventListener("spotify_import_track", onSpotifyImportTrack);
      source.removeEventListener("track", onTrack);
      source.removeEventListener("error", onError);
      source.close();
      if (timer !== null) clearTimeout(timer);
    };
  }, [queryClient]);
}
