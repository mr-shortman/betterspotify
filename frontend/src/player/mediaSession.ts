import { useEffect, useRef } from "react";
import { isIos } from "../lib/platform";
import { nativeApp } from "../native/app";
import { currentTrack, usePlayer } from "./store";

function getMediaSession(): MediaSession | null {
  // The Android app has a media session of its own.
  if (nativeApp !== null) return null;
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return null;
  return navigator.mediaSession ?? null;
}

export function useMediaSession(ios: boolean = isIos()): void {
  // The lock screen belongs to the device that makes the sound.
  const local = usePlayer((state) => state.role === "local");
  const track = usePlayer((state) => (state.role === "local" ? currentTrack(state) : null));
  const isPlaying = usePlayer((state) => state.isPlaying);
  const positionMs = usePlayer((state) => state.positionMs);
  const durationMs = usePlayer((state) => state.durationMs);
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
    session.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist.name,
      album: track.album?.title ?? "",
      artwork: [
        {
          src: `/api/covers/${track.youtube_id}?size=120`,
          sizes: "120x120",
          type: "image/jpeg",
        },
        {
          src: `/api/covers/${track.youtube_id}?size=600`,
          sizes: "600x600",
          type: "image/jpeg",
        },
      ],
    });
  }, [track?.id, track?.title, track?.artist.name, track?.album?.title, track?.youtube_id]);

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
