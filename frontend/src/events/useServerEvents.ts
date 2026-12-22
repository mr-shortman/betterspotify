import { useEffect, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { checkConnection } from "../lib/connection";
import type { PlayerSession, ServerEvent } from "../lib/types";
import { playerSync } from "../player/session";
import { usePlayer } from "../player/store";
import { applyServerEvent } from "./applyServerEvent";

const BATCH_MS = 500;

function matchesPrefix(queryKey: QueryKey, prefix: QueryKey): boolean {
  return prefix.every((part, index) => queryKey[index] === part);
}

const EVENT_SOURCE_CLOSED = 2;
const REOPEN_MS = 5000;

/** `query` registers this page as a playback device; the stream is opened again when it changes. */
export function useServerEvents(query = "") {
  const [generation, setGeneration] = useState(0);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const source = new EventSource(`/api/events${query}`);
    let reopen: ReturnType<typeof setTimeout> | null = null;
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
    const onDevices = listener("devices");

    function onPlayer(message: Event) {
      errorCount = 0;
      if (!(message instanceof MessageEvent)) return;
      playerSync.receive(JSON.parse(String(message.data)) as PlayerSession);
    }

    function onPlayerVolume(message: Event) {
      errorCount = 0;
      if (!(message instanceof MessageEvent)) return;
      const data = JSON.parse(String(message.data)) as { volume: number | null };
      playerSync.receiveVolume(data.volume);
    }

    // A page restored from the back/forward cache has said goodbye to the server.
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) setGeneration((value) => value + 1);
    }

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
      // After an error page (a proxy while the server restarts) the browser gives up; try again.
      if (source.readyState === EVENT_SOURCE_CLOSED && reopen === null) {
        reopen = setTimeout(() => setGeneration((value) => value + 1), REOPEN_MS);
      }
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
    source.addEventListener("devices", onDevices);
    source.addEventListener("player", onPlayer);
    source.addEventListener("player_volume", onPlayerVolume);
    source.addEventListener("error", onError);
    window.addEventListener("pageshow", onPageShow);

    return () => {
      source.removeEventListener("job", onJob);
      source.removeEventListener("job_item", onJobItem);
      source.removeEventListener("spotify_import", onSpotifyImport);
      source.removeEventListener("spotify_import_track", onSpotifyImportTrack);
      source.removeEventListener("track", onTrack);
      source.removeEventListener("devices", onDevices);
      source.removeEventListener("player", onPlayer);
      source.removeEventListener("player_volume", onPlayerVolume);
      source.removeEventListener("error", onError);
      window.removeEventListener("pageshow", onPageShow);
      source.close();
      if (reopen !== null) clearTimeout(reopen);
      if (timer !== null) clearTimeout(timer);
    };
  }, [queryClient, query, generation]);
}
