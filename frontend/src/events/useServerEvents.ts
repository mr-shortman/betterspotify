import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../lib/api";
import { takeCachedAnswer } from "../lib/cachedAnswers";
import { setReachable, useConnection } from "../lib/connection";
import type { ChangedEvent, PartyView, PlayerSession, ServerEvent, SyncEvent } from "../lib/types";
import { nativeApp } from "../native/app";
import { useOffline } from "../offline/store";
import { syncAfterLibraryChange, syncOffline } from "../offline/sync";
import { partySync } from "../party/sync";
import { playerSync } from "../player/session";
import { usePlayer } from "../player/store";
import { applyServerEvent } from "./applyServerEvent";
import { Refetcher } from "./refetch";
import { ServerStream, type StreamEventType } from "./stream";
import { KnownVersions, TOPIC_KEYS } from "./topics";

/** Downloaded lists follow their list on the server, no matter which page is open. */
function syncDownloads(): void {
  if (useOffline.getState().sources.length > 0) void syncOffline();
}

/** `query` registers this page as a playback device; the stream is opened again when it changes. */
export function useServerEvents(query = "", loggedIn = true) {
  const queryClient = useQueryClient();
  const offlineMode = useConnection((state) => state.offlineMode);
  const enabled = loggedIn && !offlineMode;

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return;
    const versions = new KnownVersions();
    const refetcher = new Refetcher(queryClient);

    /** Fetch again what an interruption spoiled: the event had arrived, but not the new data. */
    function repair() {
      // A slow answer of the service worker may have been older than what the server has.
      if (takeCachedAnswer()) refetcher.schedule([["playlists"], ["playlist"], ["likes"], ["me"], ["home"]]);
      void queryClient.refetchQueries({
        type: "active",
        predicate: ({ state }) =>
          state.fetchStatus === "idle" &&
          state.error instanceof ApiError &&
          (state.error.status === 0 || state.error.status >= 500),
      });
    }

    function onSync(sync: SyncEvent) {
      const topics = versions.sync(sync);
      queryClient.setQueryData(["devices"], sync.devices);
      // First the party: in one the own session waits.
      partySync.receive(sync.party);
      playerSync.receive(sync.player);
      setReachable(true);
      if (topics === null) void queryClient.invalidateQueries();
      else refetcher.schedule(topics.filter((topic) => topic !== "devices").flatMap((topic) => TOPIC_KEYS[topic]));
      if (topics !== null) repair();
      if (topics === null || topics.includes("playlists") || topics.includes("likes")) syncDownloads();
      else if (topics.includes("library")) syncAfterLibraryChange();
    }

    function onTrack(track: { id: number; status: string; youtube_id: string }) {
      if (track.status === "deleted") usePlayer.getState().removeTrackEverywhere(track.id);
      else if (track.status === "ready") usePlayer.getState().updateSource(track.id, track.youtube_id);
      else return;
      syncAfterLibraryChange();
    }

    function onEvent(type: StreamEventType, data: unknown, id: string) {
      versions.see(id);
      switch (type) {
        case "sync":
          onSync(data as SyncEvent);
          return;
        case "ping":
          repair();
          return;
        case "player":
          playerSync.receive(data as PlayerSession);
          return;
        case "party":
          partySync.receive(data as PartyView);
          return;
        case "player_volume": {
          const { volume, seq } = data as { volume: number | null; seq: number };
          playerSync.receiveVolume(volume, seq);
          return;
        }
        case "transfer_request":
          void playerSync.acceptTransfer((data as { transfer_id: string }).transfer_id);
          return;
        case "track":
          onTrack(data as { id: number; status: string; youtube_id: string });
          break;
        case "changed": {
          const { topic } = data as ChangedEvent;
          if (topic === "playlists" || topic === "likes") syncDownloads();
          else if (topic === "library") syncAfterLibraryChange();
          break;
        }
      }
      applyServerEvent(queryClient, { type, data } as ServerEvent, refetcher.schedule);
    }

    const stream = new ServerStream(`/api/events${query}`, {
      onEvent,
      isCurrent: (answer) => versions.isCurrent(answer) && playerSync.isCurrent(answer) && partySync.isCurrent(answer),
      onLoginDoubt: () => void queryClient.invalidateQueries({ queryKey: ["me"] }),
    });

    function onVisibilityChange() {
      if (document.visibilityState === "visible") stream.wake();
    }
    function onWake() {
      stream.wake();
    }
    function onPageShow(event: PageTransitionEvent) {
      // A page restored from the back/forward cache has said goodbye to the server.
      if (event.persisted) stream.open();
    }
    const unsubscribe = useConnection.subscribe((state, previous) => {
      if (state.online && !previous.online) stream.wake();
    });
    // The app opens the stream in the name of this device while the page sleeps.
    nativeApp?.send({ type: "registration", query });
    if (!nativeApp?.suspended) stream.start();
    const offSuspend = nativeApp?.on("suspend", () => stream.stop());
    const offResume = nativeApp?.on("resume", () => stream.start());
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    window.addEventListener("pageshow", onPageShow);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      window.removeEventListener("pageshow", onPageShow);
      unsubscribe();
      offSuspend?.();
      offResume?.();
      stream.stop();
      refetcher.stop();
    };
  }, [queryClient, query, enabled]);
}
