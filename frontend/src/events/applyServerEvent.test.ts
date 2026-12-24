import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useConnection } from "../lib/connection";
import type {
  Job,
  JobDetail,
  JobItem,
  SpotifyImport,
  SpotifyImportDetail,
  SpotifyImportTrack,
  Track,
} from "../lib/types";
import { currentTrack, resetPlayer, usePlayer } from "../player/store";
import { applyServerEvent } from "./applyServerEvent";
import { useServerEvents } from "./useServerEvents";

function track(id: number): Track {
  return {
    id,
    youtube_id: `vid${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    can_make_private: false,
  };
}

function job(id: number, overrides: Partial<Job> = {}): Job {
  return {
    id,
    url: `https://youtu.be/vid${id}`,
    type: "video",
    title: `Job ${id}`,
    status: "running",
    total: 1,
    done: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    unresolved: 0,
    archived_at: null,
    private: false,
    playlist_id: null,
    created_at: "2026-01-01T00:00:00Z",
    finished_at: null,
    user: { id: 1, username: "ada" },
    ...overrides,
  };
}

function jobItem(id: number, overrides: Partial<JobItem> = {}): JobItem {
  return {
    id,
    position: id,
    youtube_id: `vid${id}`,
    title: `Item ${id}`,
    status: "downloading",
    progress: 0.5,
    attempts: 1,
    error_code: null,
    error: null,
    track_id: null,
    unresolved: false,
    ...overrides,
  };
}

function spotifyImport(id: number, overrides: Partial<SpotifyImport> = {}): SpotifyImport {
  return {
    id,
    source: "link",
    url: "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe",
    name: `Spotify ${id}`,
    spotify_playlist_id: "37i9dQZF1DX4UtSsGT1Sbe",
    cover_url: null,
    status: "searching",
    total: 2,
    searched: 0,
    truncated: false,
    job_id: null,
    playlist_id: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function spotifyTrack(id: number, overrides: Partial<SpotifyImportTrack> = {}): SpotifyImportTrack {
  return {
    id,
    position: id,
    spotify_track_id: `sp${id}`,
    title: `Song ${id}`,
    artists: ["Artist"],
    album: null,
    year: null,
    duration_ms: 180000,
    added_at: null,
    search_status: "done",
    error_code: null,
    query: null,
    candidates: [],
    selected_youtube_id: null,
    ...overrides,
  };
}

describe("applyServerEvent", () => {
  it("replaces a job in every cached jobs list and prepends unknown jobs", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["jobs", "mine"], [job(8), job(7)]);
    queryClient.setQueryData(["jobs", "all"], [job(7)]);
    const schedule = vi.fn();

    applyServerEvent(queryClient, { type: "job", data: job(7, { status: "done" }) }, schedule);
    expect(queryClient.getQueryData(["jobs", "mine"])).toEqual([
      job(8),
      job(7, { status: "done" }),
    ]);
    expect(queryClient.getQueryData(["jobs", "all"])).toEqual([job(7, { status: "done" })]);

    applyServerEvent(queryClient, { type: "job", data: job(9) }, schedule);
    expect(queryClient.getQueryData(["jobs", "mine"])).toEqual([
      job(9),
      job(8),
      job(7, { status: "done" }),
    ]);
    expect(schedule).not.toHaveBeenCalled();
  });

  it("merges a job into cached job detail and keeps its items", () => {
    const queryClient = new QueryClient();
    const detail: JobDetail = { ...job(7), items: [jobItem(1), jobItem(2)] };
    queryClient.setQueryData(["job", 7], detail);

    applyServerEvent(
      queryClient,
      { type: "job", data: job(7, { status: "done", done: 1 }) },
      vi.fn(),
    );
    const updated = queryClient.getQueryData<JobDetail>(["job", 7]);
    expect(updated?.status).toBe("done");
    expect(updated?.done).toBe(1);
    expect(updated?.items).toEqual(detail.items);
  });

  it("replaces a job item in cached job detail and ignores missing detail", () => {
    const queryClient = new QueryClient();
    const schedule = vi.fn();
    const detail: JobDetail = { ...job(7), items: [jobItem(1), jobItem(2)] };
    queryClient.setQueryData(["job", 7], detail);

    const replacement = jobItem(2, { status: "done", progress: 1 });
    applyServerEvent(
      queryClient,
      { type: "job_item", data: { job_id: 7, item: replacement } },
      schedule,
    );
    expect(queryClient.getQueryData<JobDetail>(["job", 7])?.items).toEqual([
      jobItem(1),
      replacement,
    ]);

    applyServerEvent(
      queryClient,
      { type: "job_item", data: { job_id: 99, item: replacement } },
      schedule,
    );
    expect(queryClient.getQueryData(["job", 99])).toBeUndefined();
  });

  it("schedules invalidation keys for a track event", () => {
    const queryClient = new QueryClient();
    const schedule = vi.fn();
    applyServerEvent(
      queryClient,
      { type: "track", data: { id: 7, youtube_id: "vid7", status: "ready" } },
      schedule,
    );
    expect(schedule).toHaveBeenCalledWith([
      ["tracks"],
      ["track", 7],
      ["playlists"],
      ["playlist"],
      ["artists"],
      ["artist"],
      ["albums"],
      ["album"],
      ["likes"],
      ["history"],
      ["home"],
      ["search"],
      ["radio"],
      ["jobs"],
      ["job"],
      ["ytmusic", "artist"],
      ["uploads"],
    ]);
  });

  it("keeps jobs of others and archived jobs out of the own downloads", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["me"], { id: 1 });
    queryClient.setQueryData(["jobs", "mine"], [job(7)]);
    queryClient.setQueryData(["jobs", "archive", 100], [job(3, { archived_at: "2026-01-02T00:00:00Z" })]);
    queryClient.setQueryData(["jobs", "all"], [job(7)]);
    const ids = (...key: unknown[]) => queryClient.getQueryData<Job[]>(["jobs", ...key])?.map((item) => item.id);

    applyServerEvent(queryClient, { type: "job", data: job(8, { user: { id: 2, username: "bob" } }) }, vi.fn());
    expect([ids("mine"), ids("archive", 100), ids("all")]).toEqual([[7], [3], [8, 7]]);

    // Trying again takes a job out of the archive.
    applyServerEvent(queryClient, { type: "job", data: job(3) }, vi.fn());
    expect([ids("mine"), ids("archive", 100)]).toEqual([[3, 7], []]);
  });

  it("updates a Spotify import in cached lists and prepends unknown imports", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["spotify-imports"], [spotifyImport(8), spotifyImport(7)]);
    queryClient.setQueryData(["spotify-imports", "mine"], [spotifyImport(7)]);
    const schedule = vi.fn();

    applyServerEvent(
      queryClient,
      { type: "spotify_import", data: spotifyImport(7, { status: "review", searched: 2 }) },
      schedule,
    );
    expect(queryClient.getQueryData(["spotify-imports"])).toEqual([
      spotifyImport(8),
      spotifyImport(7, { status: "review", searched: 2 }),
    ]);
    expect(queryClient.getQueryData(["spotify-imports", "mine"])).toEqual([
      spotifyImport(7, { status: "review", searched: 2 }),
    ]);

    applyServerEvent(queryClient, { type: "spotify_import", data: spotifyImport(9) }, schedule);
    expect(queryClient.getQueryData(["spotify-imports"])).toEqual([
      spotifyImport(9),
      spotifyImport(8),
      spotifyImport(7, { status: "review", searched: 2 }),
    ]);
    expect(queryClient.getQueryData(["spotify-imports", "mine"])).toEqual([
      spotifyImport(9),
      spotifyImport(7, { status: "review", searched: 2 }),
    ]);
    expect(schedule).not.toHaveBeenCalled();
  });

  it("merges a Spotify import into cached detail and keeps its tracks", () => {
    const queryClient = new QueryClient();
    const tracks = [spotifyTrack(1), spotifyTrack(2)];
    queryClient.setQueryData<SpotifyImportDetail>(["spotify-import", 7], {
      ...spotifyImport(7),
      tracks,
    });

    applyServerEvent(
      queryClient,
      { type: "spotify_import", data: spotifyImport(7, { status: "review", searched: 2 }) },
      vi.fn(),
    );
    const updated = queryClient.getQueryData<SpotifyImportDetail>(["spotify-import", 7]);
    expect(updated?.status).toBe("review");
    expect(updated?.searched).toBe(2);
    expect(updated?.tracks).toEqual(tracks);

    applyServerEvent(queryClient, { type: "spotify_import", data: spotifyImport(99) }, vi.fn());
    expect(queryClient.getQueryData(["spotify-import", 99])).toBeUndefined();
  });

  it("replaces a Spotify import track in cached detail and ignores missing detail", () => {
    const queryClient = new QueryClient();
    const schedule = vi.fn();
    queryClient.setQueryData<SpotifyImportDetail>(["spotify-import", 7], {
      ...spotifyImport(7),
      tracks: [spotifyTrack(1), spotifyTrack(2)],
    });

    const replacement = spotifyTrack(2, { selected_youtube_id: "dQw4w9WgXcQ" });
    applyServerEvent(
      queryClient,
      { type: "spotify_import_track", data: { import_id: 7, track: replacement } },
      schedule,
    );
    expect(
      queryClient.getQueryData<SpotifyImportDetail>(["spotify-import", 7])?.tracks,
    ).toEqual([spotifyTrack(1), replacement]);

    applyServerEvent(
      queryClient,
      { type: "spotify_import_track", data: { import_id: 99, track: replacement } },
      schedule,
    );
    expect(queryClient.getQueryData(["spotify-import", 99])).toBeUndefined();
    expect(schedule).not.toHaveBeenCalled();
  });
});

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  closed = false;
  listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: (event: Event) => void) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== listener),
    );
  }

  close() {
    this.closed = true;
  }

  emit(type: string, data?: unknown) {
    const event =
      data === undefined
        ? new Event(type)
        : new MessageEvent(type, { data: JSON.stringify(data) });
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function setupHook() {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  const result = renderHook(() => useServerEvents(), { wrapper });
  return { queryClient, ...result };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeEventSource.instances = [];
  useConnection.setState({ online: true });
});

describe("useServerEvents", () => {
  it("batches track invalidations for 500 ms into one invalidateQueries call", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    const { queryClient, unmount } = setupHook();
    const source = FakeEventSource.instances[0];
    expect(source?.url).toBe("/api/events");

    const keys = [
      ["tracks", { sort: "added_at" }],
      ["track", 7],
      ["playlists", "library"],
      ["playlist", 1],
      ["artists"],
      ["artist", 1],
      ["albums"],
      ["album", 1],
      ["likes"],
      ["history"],
      ["home"],
      ["search", "ada"],
    ];
    for (const key of keys) queryClient.setQueryData(key, []);
    queryClient.setQueryData(["me"], { id: 1 });
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    act(() => {
      source?.emit("track", { id: 7, youtube_id: "vid7", status: "ready" });
      source?.emit("track", { id: 7, youtube_id: "vid7", status: "ready" });
    });
    expect(spy).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(499);
    });
    expect(spy).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ refetchType: "active" }));
    for (const key of keys) {
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
    expect(queryClient.getQueryState(["me"])?.isInvalidated).toBe(false);

    unmount();
    expect(source?.closed).toBe(true);
  });

  it("invalidates me after three errors in a row, reset by a message", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { queryClient, unmount } = setupHook();
    const source = FakeEventSource.instances[0];
    queryClient.setQueryData(["me"], { id: 1 });
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    act(() => {
      source?.emit("error");
      source?.emit("error");
      source?.emit("error");
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: ["me"] });

    spy.mockClear();
    act(() => {
      source?.emit("job", job(3));
      source?.emit("error");
      source?.emit("error");
    });
    expect(spy).not.toHaveBeenCalled();
    act(() => {
      source?.emit("error");
    });
    expect(spy).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("removes a deleted track from the player queue", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    resetPlayer();
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, { type: "tracks", id: null });
    const { unmount } = setupHook();
    const source = FakeEventSource.instances[0];

    act(() => {
      source?.emit("track", { id: 2, youtube_id: "vid2", status: "deleted" });
    });
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 3]);
    expect(currentTrack(usePlayer.getState())?.id).toBe(1);

    act(() => {
      source?.emit("track", { id: 1, youtube_id: "vid1", status: "deleted" });
    });
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([3]);
    expect(currentTrack(usePlayer.getState())?.id).toBe(3);

    unmount();
    resetPlayer();
  });

  it("updates the queue source on a ready track event and ignores pending", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    resetPlayer();
    usePlayer
      .getState()
      .playContext([track(1), track(2)], 0, { type: "tracks", id: null });
    const { unmount } = setupHook();
    const source = FakeEventSource.instances[0];

    act(() => {
      source?.emit("track", { id: 2, youtube_id: "newid000001", status: "ready" });
    });
    expect(usePlayer.getState().queue.map((item) => item.youtube_id)).toEqual([
      "vid1",
      "newid000001",
    ]);

    // The queue also shows a new cover, in its color.
    const cover = { cover_id: "chosen00001", cover_color: { hue: 40, saturation: 1 } };
    act(() => {
      source?.emit("track", { id: 2, youtube_id: "newid000001", status: "ready", ...cover });
    });
    expect(usePlayer.getState().queue[1]).toMatchObject({ ...cover, has_cover: true });
    act(() => {
      source?.emit("track", { id: 2, youtube_id: "newid000001", status: "ready", cover_id: null, cover_color: null });
    });
    expect(usePlayer.getState().queue[1]).toMatchObject({ cover_id: null, cover_color: null, has_cover: false });

    act(() => {
      source?.emit("track", { id: 2, youtube_id: "other0000002", status: "pending" });
    });
    expect(usePlayer.getState().queue[1]?.youtube_id).toBe("newid000001");

    unmount();
    resetPlayer();
  });

  it("listens to spotify_import and spotify_import_track events", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { queryClient, unmount } = setupHook();
    const source = FakeEventSource.instances[0];
    queryClient.setQueryData(["spotify-imports"], [spotifyImport(7)]);
    queryClient.setQueryData<SpotifyImportDetail>(["spotify-import", 7], {
      ...spotifyImport(7),
      tracks: [spotifyTrack(1), spotifyTrack(2)],
    });

    act(() => {
      source?.emit("spotify_import", spotifyImport(7, { status: "review", searched: 2 }));
      source?.emit("spotify_import_track", {
        import_id: 7,
        track: spotifyTrack(2, { selected_youtube_id: "dQw4w9WgXcQ" }),
      });
    });
    expect(queryClient.getQueryData<SpotifyImport[]>(["spotify-imports"])?.[0]?.status).toBe(
      "review",
    );
    expect(
      queryClient.getQueryData<SpotifyImportDetail>(["spotify-import", 7])?.tracks[1]
        ?.selected_youtube_id,
    ).toBe("dQw4w9WgXcQ");
    expect(source?.listeners.get("spotify_import")).toHaveLength(1);
    expect(source?.listeners.get("spotify_import_track")).toHaveLength(1);
    unmount();
  });
});
