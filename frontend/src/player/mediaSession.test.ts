import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerContext, Track } from "../lib/types";
import { useMediaSession } from "./mediaSession";
import { resetPlayer, usePlayer } from "./store";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: `Artist ${id}` },
    album: { id: 2, title: "Album" },
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: true,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    can_make_private: false,
    ...overrides,
  };
}

const ctx: PlayerContext = { type: "tracks", id: null };

class FakeMediaMetadata {
  title = "";
  artist = "";
  album = "";
  artwork: MediaImage[] = [];

  constructor(init: MediaMetadataInit = {}) {
    Object.assign(this, init);
  }
}

let handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {};
let session: {
  metadata: FakeMediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler: ReturnType<typeof vi.fn>;
  setPositionState: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  resetPlayer();
  handlers = {};
  session = {
    metadata: null,
    playbackState: "none",
    setActionHandler: vi.fn((action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      if (handler) handlers[action] = handler;
      else delete handlers[action];
    }),
    setPositionState: vi.fn(),
  };
  Object.defineProperty(navigator, "mediaSession", { value: session, configurable: true });
  vi.stubGlobal("MediaMetadata", FakeMediaMetadata);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "mediaSession");
});

describe("useMediaSession", () => {
  it("sets metadata with two cover artworks and nexttrack calls next", () => {
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    const { unmount } = renderHook(() => useMediaSession());
    const metadata = session.metadata;
    expect(metadata?.title).toBe("Song 1");
    expect(metadata?.artist).toBe("Artist 1");
    expect(metadata?.artwork).toEqual([
      { src: "/api/covers/vid00000001?size=120", sizes: "120x120", type: "image/jpeg" },
      { src: "/api/covers/vid00000001?size=600", sizes: "600x600", type: "image/jpeg" },
    ]);
    expect(handlers.nexttrack).toBeTypeOf("function");

    act(() => {
      handlers.nexttrack?.({ action: "nexttrack" });
    });
    expect(usePlayer.getState().index).toBe(1);
    unmount();
  });

  it("follows playback state and handles seek handlers", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const { unmount } = renderHook(() => useMediaSession());
    expect(session.playbackState).toBe("playing");
    act(() => {
      usePlayer.getState().pause();
    });
    expect(session.playbackState).toBe("paused");

    act(() => {
      handlers.seekto?.({ action: "seekto", seekTime: 12 });
    });
    expect(usePlayer.getState().seekRequest).toBe(12000);
    act(() => {
      handlers.seekbackward?.({ action: "seekbackward" });
    });
    expect(usePlayer.getState().seekRequest).toBe(2000);
    unmount();
  });

  it("omits seekbackward and seekforward on iOS and registers the other actions", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const { unmount } = renderHook(() => useMediaSession(true));
    expect(handlers.seekbackward).toBeUndefined();
    expect(handlers.seekforward).toBeUndefined();
    for (const action of ["play", "pause", "previoustrack", "nexttrack", "seekto"] as const) {
      expect(handlers[action]).toBeTypeOf("function");
    }
    unmount();
  });

  it("registers all handlers off iOS", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const { unmount } = renderHook(() => useMediaSession(false));
    for (const action of [
      "play",
      "pause",
      "previoustrack",
      "nexttrack",
      "seekto",
      "seekbackward",
      "seekforward",
    ] as const) {
      expect(handlers[action]).toBeTypeOf("function");
    }
    unmount();
  });

  it("sets position state at most once per second when duration is known", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.getState().setDuration(180000);
    usePlayer.getState().setPosition(30000);
    const { unmount } = renderHook(() => useMediaSession());
    expect(session.setPositionState).toHaveBeenCalledTimes(1);
    expect(session.setPositionState).toHaveBeenLastCalledWith({
      duration: 180,
      position: 30,
      playbackRate: 1,
    });

    act(() => {
      usePlayer.getState().setPosition(40000);
    });
    expect(session.setPositionState).toHaveBeenCalledTimes(1);

    now.mockReturnValue(2000);
    act(() => {
      usePlayer.getState().setPosition(50000);
    });
    expect(session.setPositionState).toHaveBeenCalledTimes(2);
    expect(session.setPositionState).toHaveBeenLastCalledWith({
      duration: 180,
      position: 50,
      playbackRate: 1,
    });
    unmount();
  });

  it("does not set position state without a duration", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const { unmount } = renderHook(() => useMediaSession());
    expect(session.setPositionState).not.toHaveBeenCalled();
    unmount();
  });
});
