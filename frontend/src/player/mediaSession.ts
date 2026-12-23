import { useEffect, useRef } from "react";
import { useConnection } from "../lib/connection";
import { isIos } from "../lib/platform";
import { nativeApp } from "../native/app";
import { storedCover } from "../offline/files";
import { currentTrack, makesSound, usePlayer } from "./store";

function getMediaSession(): MediaSession | null {
  // The Android app has a media session of its own.
  if (nativeApp !== null) return null;
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return null;
  return navigator.mediaSession ?? null;
}

export function useMediaSession(ios: boolean = isIos()): void {
  // The lock screen belongs to the device that makes the sound.
  const local = usePlayer(makesSound);
  const track = usePlayer((state) => (makesSound(state) ? currentTrack(state) : null));
  const isPlaying = usePlayer((state) => state.isPlaying);
  const positionMs = usePlayer((state) => state.positionMs);
  const durationMs = usePlayer((state) => state.durationMs);
  const offlineMode = useConnection((state) => state.offlineMode);
  const lastPositionUpdate = useRef(-Infinity);

  useEffect(() => {
    const session = getMediaSession();
    if (!session || !local) return;
    const handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {
      play: () => usePlayer.getState().play(),
      pause: () => usePlayer.getState().pause(),
      previoustrack: () => usePlayer.getState().previous(),
      nexttrack: () => usePlayer.getState().next(),
      seekto: (details) => {
        if (typeof details.seekTime === "number") {
          usePlayer.getState().seek(Math.max(0, details.seekTime * 1000));
        }
      },
    };
    if (!ios) {
      handlers.seekbackward = () => {
        const state = usePlayer.getState();
        state.seek(Math.max(0, state.positionMs - 10000));
      };
      handlers.seekforward = () => {
        const state = usePlayer.getState();
        const target = state.positionMs + 10000;
        state.seek(state.durationMs > 0 ? Math.min(state.durationMs, target) : target);
      };
    }
    for (const [action, handler] of Object.entries(handlers)) {
      try {
        session.setActionHandler(action as MediaSessionAction, handler);
      } catch {
        // Unsupported actions throw in some browsers.
      }
    }
    return () => {
      for (const action of Object.keys(handlers)) {
        try {
          session.setActionHandler(action as MediaSessionAction, null);
        } catch {
          // Ignore unsupported actions.
        }
      }
    };
  }, [ios, local]);

  useEffect(() => {
    const session = getMediaSession();
    if (!session) return;
    if (!track) {
      session.metadata = null;
      return;
    }
    if (typeof MediaMetadata === "undefined") return;
    const show = (artwork: MediaImage[]) => {
      session.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist.name,
        album: track.album?.title ?? "",
        artwork,
      });
    };
    if (!offlineMode) {
      show(
        [120, 600].map((size) => ({
          src: `/api/covers/${track.youtube_id}?size=${size}`,
          sizes: `${size}x${size}`,
          type: "image/jpeg",
        })),
      );
      return;
    }
    // The browser loads these pictures itself, past the service worker.
    show([]);
    let objectUrl: string | null = null;
    let current = true;
    void storedCover(track.youtube_id).then((cover) => {
      if (!current || cover === null) return;
      objectUrl = URL.createObjectURL(cover);
      show([{ src: objectUrl, sizes: "600x600", type: "image/jpeg" }]);
    });
    return () => {
      current = false;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [track?.id, track?.title, track?.artist.name, track?.album?.title, track?.youtube_id, offlineMode]);

  useEffect(() => {
    const session = getMediaSession();
    if (!session) return;
    session.playbackState = track ? (isPlaying ? "playing" : "paused") : "none";
  }, [isPlaying, track?.id]);

  useEffect(() => {
    const session = getMediaSession();
    if (!session || !local || durationMs <= 0) return;
    const now = Date.now();
    if (now - lastPositionUpdate.current < 1000) return;
    lastPositionUpdate.current = now;
    try {
      session.setPositionState({
        duration: durationMs / 1000,
        position: Math.min(Math.max(0, positionMs), durationMs) / 1000,
        playbackRate: 1,
      });
    } catch {
      // Some browsers throw for unsupported position states.
    }
  }, [positionMs, durationMs, local]);
}
