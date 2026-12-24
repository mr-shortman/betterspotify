import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnection } from "../lib/connection";
import type { PlaylistDetail, Track } from "../lib/types";
import { installFakeCaches, type FakeCaches } from "../test/fakeCaches";
import {
  COVERS_CACHE,
  META_CACHE,
  offlineSupported,
  readState,
  saveTrack,
  writeState,
  type OfflineSource,
} from "./files";
import { AUDIO_CACHE, offlineAudioUrl, storedIds } from "./places";
import { loadOffline, clearOffline, disableSource, enableSource, syncOffline } from "./sync";
import { missingTracks, useOffline, wantedTracks } from "./store";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Track ${id}`,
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
    ...overrides,
  };
}

function entry(item: Track, position = 0) {
  return {
    track: item,
    position,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    can_remove: true,
  };
}

function playlistDetail(id: number, name: string, tracks: Track[]): PlaylistDetail {
  return {
    id,
    name,
    description: "",
    visibility: "private",
    owner: { id: 1, username: "ada" },
    track_count: tracks.length,
    duration_s: 180 * tracks.length,
    cover_youtube_ids: [],
    has_custom_cover: false,
    followed: false,
    is_owner: true,
    can_add: true,
    can_reorder: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    entries: tracks.map((item, index) => entry(item, index)),
  };
}

function playlistSource(id: number, tracks: Track[] = []): OfflineSource {
  return { key: `playlist:${id}`, type: "playlist", id, name: `Playlist ${id}`, tracks };
}

function likedSource(tracks: Track[] = []): OfflineSource {
  return { key: "liked", type: "liked", id: null, name: "", tracks };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function errorResponse(status: number, code: string, message = "error"): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function audioResponse(size: number): Response {
  return new Response("audio-bytes", {
    status: 200,
    headers: { "Content-Type": "audio/mp4", "Content-Length": String(size) },
  });
}

function coverResponse(): Response {
  return new Response("jpeg-bytes", {
    status: 200,
    headers: { "Content-Type": "image/jpeg" },
  });
}

function pathOf(input: RequestInfo | URL): string {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, "http://localhost/");
  return `${url.pathname}${url.search}`;
}

interface FetchHandlers {
  [path: string]: (init?: RequestInit) => Response | Promise<Response> | never;
}

function stubFetch(handlers: FetchHandlers) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const pathname = path.split("?")[0] ?? path;
    const method = init?.method ?? "GET";
    const handler =
      handlers[`${method} ${path}`] ?? handlers[`${method} ${pathname}`];
    if (!handler) return errorResponse(404, "not_found");
    return handler(init);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestsTo(fetchMock: ReturnType<typeof stubFetch>, fragment: string): number {
  return fetchMock.mock.calls.filter(([input]) => pathOf(input).includes(fragment)).length;
}

async function cacheKeys(cachesStorage: FakeCaches, name: string): Promise<string[]> {
  const cache = await cachesStorage.open(name);
  return (await cache.keys()).map((key) => pathOf(key.url));
}

let originalStorage: PropertyDescriptor | undefined;

beforeEach(() => {
  originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  useOffline.setState({
    userId: null,
    sources: [],
    available: new Set<string>(),
    bytes: {},
    status: "idle",
  });
  useConnection.setState({ online: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(navigator, "locks");
  if (originalStorage) {
    Object.defineProperty(navigator, "storage", originalStorage);
  } else {
    Reflect.deleteProperty(navigator, "storage");
  }
});

describe("offline files", () => {
  it("computes wanted and missing tracks", () => {
    const a = track(1);
    const b = track(2);
    const pending = track(3, { status: "pending" });
    const sources = [playlistSource(1, [a, pending]), likedSource([a, b])];
    expect([...wantedTracks(sources).values()].map((item) => item.youtube_id)).toEqual([
      "vid1",
      "vid2",
    ]);
    expect(
      missingTracks(sources, new Set(["vid1"])).map((item) => item.youtube_id),
    ).toEqual(["vid2"]);
    expect(offlineAudioUrl("abc")).toBe("/offline/audio/abc.m4a");
  });

  it("returns null for unreadable state", async () => {
    const fake = installFakeCaches();
    const cache = await fake.open(META_CACHE);
    await cache.put("/offline/state.json", new Response("{not json"));
    expect(await readState()).toBeNull();
    expect(offlineSupported()).toBe(true);
  });

  it("throws ApiError with unknown_error when the stream is not ok", async () => {
    installFakeCaches();
    stubFetch({ "GET /api/tracks/1/stream": () => errorResponse(404, "track_not_found") });
    await expect(saveTrack(track(1))).rejects.toMatchObject({
      status: 404,
      code: "unknown_error",
    });
  });
});

describe("offline sync", () => {
  it("downloads ready tracks, stores covers and asks for persistent storage", async () => {
    const fake = installFakeCaches();
    const persist = vi.fn(async () => true);
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: { persist },
    });
    const a = track(1, { youtube_id: "A", has_cover: true });
    const b = track(2, { youtube_id: "B", has_cover: true });
    const c = track(3, { youtube_id: "C", status: "pending", has_cover: true });
    stubFetch({
      "GET /api/playlists/7": () => jsonResponse(playlistDetail(7, "Road", [a, b, c])),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(111),
      "GET /api/tracks/2/stream": () => audioResponse(222),
      "GET /api/tracks/3/stream": () => audioResponse(333),
      "GET /api/covers/A": () => coverResponse(),
      "GET /api/covers/B": () => coverResponse(),
      "GET /api/covers/C": () => coverResponse(),
    });

    await loadOffline(1);
    await enableSource(playlistSource(7));

    expect(await cacheKeys(fake, AUDIO_CACHE)).toEqual([
      "/offline/audio/A.m4a",
      "/offline/audio/B.m4a",
    ]);
    const state = useOffline.getState();
    expect([...state.available].sort()).toEqual(["A", "B"]);
    expect(state.bytes).toEqual({ A: 111, B: 222 });
    const covers = await cacheKeys(fake, COVERS_CACHE);
    expect(covers).toEqual([
      "/api/covers/A?size=120",
      "/api/covers/A?size=600",
      "/api/covers/B?size=120",
      "/api/covers/B?size=600",
    ]);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(state.status).toBe("idle");
  });

  it("downloads a track shared by two sources once and keeps it until both drop it", async () => {
    const fake = installFakeCaches();
    const shared = track(1, { youtube_id: "T" });
    const fetchMock = stubFetch({
      "GET /api/playlists/1": () => jsonResponse(playlistDetail(1, "One", [shared])),
      "GET /api/likes": () => jsonResponse([shared]),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(50),
    });

    await loadOffline(1);
    await enableSource(playlistSource(1));
    await enableSource(likedSource([shared]));
    expect(requestsTo(fetchMock, "/api/tracks/1/stream")).toBe(1);

    await disableSource("playlist:1");
    expect(await storedIds()).toEqual(new Set(["T"]));

    await disableSource("liked");
    expect(await storedIds()).toEqual(new Set());
    expect(await cacheKeys(fake, AUDIO_CACHE)).toEqual([]);
  });

  it("syncs additions and removals from the server on the next run", async () => {
    const fake = installFakeCaches();
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    let serverTracks = [a, b];
    const fetchMock = stubFetch({
      "GET /api/playlists/5": () => jsonResponse(playlistDetail(5, "Live", serverTracks)),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
      "GET /api/tracks/2/stream": () => audioResponse(20),
      "GET /api/tracks/3/stream": () => audioResponse(30),
    });

    await loadOffline(1);
    await enableSource(playlistSource(5));
    expect([...useOffline.getState().available].sort()).toEqual(["A", "B"]);

    serverTracks = [b, c];
    await syncOffline();

    expect(await cacheKeys(fake, AUDIO_CACHE)).toEqual([
      "/offline/audio/B.m4a",
      "/offline/audio/C.m4a",
    ]);
    expect([...useOffline.getState().available].sort()).toEqual(["B", "C"]);
    expect(useOffline.getState().bytes).toEqual({ B: 20, C: 30 });
    expect(requestsTo(fetchMock, "/api/tracks/1/stream")).toBe(1);
    expect(requestsTo(fetchMock, "/api/tracks/2/stream")).toBe(1);
    expect(requestsTo(fetchMock, "/api/tracks/3/stream")).toBe(1);
  });

  it("removes a source and its files on 404, but keeps everything on 500", async () => {
    const fake = installFakeCaches();
    const a = track(1, { youtube_id: "A" });
    let status = 200;
    stubFetch({
      "GET /api/playlists/9": () => {
        if (status === 404) return errorResponse(404, "playlist_not_found");
        if (status === 500) return errorResponse(500, "http_error");
        return jsonResponse(playlistDetail(9, "Gone", [a]));
      },
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
    });

    await loadOffline(1);
    await enableSource(playlistSource(9));
    expect(await storedIds()).toEqual(new Set(["A"]));

    status = 500;
    await syncOffline();
    expect(useOffline.getState().sources).toHaveLength(1);
    expect(await storedIds()).toEqual(new Set(["A"]));

    status = 404;
    await syncOffline();
    expect(useOffline.getState().sources).toEqual([]);
    expect(await storedIds()).toEqual(new Set());
    expect(await cacheKeys(fake, AUDIO_CACHE)).toEqual([]);
    expect((await readState())?.sources).toEqual([]);
  });

  it("pauses on a lost connection and resumes without refetching stored tracks", async () => {
    installFakeCaches();
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    let online = true;
    let failB = true;
    const fetchMock = stubFetch({
      "GET /api/health": () => (online ? jsonResponse({ ok: true }) : errorResponse(503, "offline")),
      "GET /api/playlists/3": () => jsonResponse(playlistDetail(3, "Three", [a, b, c])),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
      "GET /api/tracks/2/stream": () => {
        if (failB) {
          online = false;
          throw new TypeError("Failed to fetch");
        }
        return audioResponse(20);
      },
      "GET /api/tracks/3/stream": () => audioResponse(30),
    });

    await loadOffline(1);
    await enableSource(playlistSource(3));
    expect(useOffline.getState().status).toBe("paused");
    expect([...useOffline.getState().available]).toEqual(["A"]);
    expect(requestsTo(fetchMock, "/api/tracks/3/stream")).toBe(0);

    online = true;
    failB = false;
    await syncOffline();
    expect(useOffline.getState().status).toBe("idle");
    expect([...useOffline.getState().available].sort()).toEqual(["A", "B", "C"]);
    expect(requestsTo(fetchMock, "/api/tracks/1/stream")).toBe(1);
    expect(requestsTo(fetchMock, "/api/tracks/3/stream")).toBe(1);
  });

  it("stops with status full when a cache.put hits the quota", async () => {
    const fake = installFakeCaches();
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    const fetchMock = stubFetch({
      "GET /api/playlists/4": () => jsonResponse(playlistDetail(4, "Four", [a, b, c])),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
      "GET /api/tracks/2/stream": () => audioResponse(20),
      "GET /api/tracks/3/stream": () => audioResponse(30),
    });
    const audioCache = await fake.open(AUDIO_CACHE);
    const originalPut = audioCache.put.bind(audioCache);
    let puts = 0;
    vi.spyOn(audioCache, "put").mockImplementation(async (request, response) => {
      puts += 1;
      if (puts === 2) {
        const error = new Error("quota");
        error.name = "QuotaExceededError";
        throw error;
      }
      return originalPut(request, response);
    });

    await loadOffline(1);
    await enableSource(playlistSource(4));

    expect(useOffline.getState().status).toBe("full");
    expect(await cacheKeys(fake, AUDIO_CACHE)).toEqual(["/offline/audio/A.m4a"]);
    expect(requestsTo(fetchMock, "/api/tracks/3/stream")).toBe(0);
  });

  it("does not let a 404 stream block other tracks or loop", async () => {
    const fake = installFakeCaches();
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const fetchMock = stubFetch({
      "GET /api/playlists/6": () => jsonResponse(playlistDetail(6, "Six", [a, b])),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => errorResponse(404, "track_not_found"),
      "GET /api/tracks/2/stream": () => audioResponse(20),
    });

    await loadOffline(1);
    await enableSource(playlistSource(6));

    expect(useOffline.getState().status).toBe("idle");
    expect(await cacheKeys(fake, AUDIO_CACHE)).toEqual(["/offline/audio/B.m4a"]);
    expect(requestsTo(fetchMock, "/api/tracks/1/stream")).toBe(1);
  });

  it("downloads a file missing from the cache again after loading", async () => {
    const fake = installFakeCaches();
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const fetchMock = stubFetch({
      "GET /api/playlists/8": () => jsonResponse(playlistDetail(8, "Eight", [a, b])),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
      "GET /api/tracks/2/stream": () => audioResponse(20),
    });

    await loadOffline(1);
    await enableSource(playlistSource(8));
    const audioCache = await fake.open(AUDIO_CACHE);
    await audioCache.delete(offlineAudioUrl("A"));

    useOffline.setState({
      userId: null,
      sources: [],
      available: new Set<string>(),
      bytes: {},
      status: "idle",
    });
    await loadOffline(1);
    expect([...useOffline.getState().available]).toEqual(["B"]);
    expect(useOffline.getState().bytes).toEqual({ B: 20 });

    await syncOffline();
    expect([...useOffline.getState().available].sort()).toEqual(["A", "B"]);
    expect(useOffline.getState().bytes).toEqual({ A: 10, B: 20 });
    expect(requestsTo(fetchMock, "/api/tracks/1/stream")).toBe(2);
  });

  it("clears all files and sources when another user logs in", async () => {
    const fake = installFakeCaches();
    const a = track(1, { youtube_id: "A", has_cover: true });
    stubFetch({
      "GET /api/covers/A": () => coverResponse(),
      "GET /api/playlists/2": () => jsonResponse(playlistDetail(2, "Two", [a])),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
    });

    await loadOffline(1);
    await enableSource(playlistSource(2));
    expect(await storedIds()).toEqual(new Set(["A"]));
    expect(await fake.has(COVERS_CACHE)).toBe(true);

    await loadOffline(2);
    expect(await fake.has(COVERS_CACHE)).toBe(false);
    expect(await fake.has(AUDIO_CACHE)).toBe(false);
    expect(await fake.has(META_CACHE)).toBe(false);
    expect(await storedIds()).toEqual(new Set());
    expect(await readState()).toBeNull();
    const state = useOffline.getState();
    expect(state.userId).toBe(2);
    expect(state.sources).toEqual([]);
    expect(state.available.size).toBe(0);
    expect(state.bytes).toEqual({});
  });

  it("never downloads a file twice with parallel sync calls", async () => {
    installFakeCaches();
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const fetchMock = stubFetch({
      "GET /api/playlists/10": () => jsonResponse(playlistDetail(10, "Ten", [a, b])),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
      "GET /api/tracks/2/stream": () => audioResponse(20),
    });
    await loadOffline(1);
    await writeState({
      version: 1,
      user_id: 1,
      sources: [playlistSource(10)],
      bytes: {},
    });
    await loadOffline(1);

    await Promise.all([syncOffline(), syncOffline()]);

    expect(requestsTo(fetchMock, "/api/tracks/1/stream")).toBe(1);
    expect(requestsTo(fetchMock, "/api/tracks/2/stream")).toBe(1);
    expect([...useOffline.getState().available].sort()).toEqual(["A", "B"]);
  });

  it("does nothing and throws nothing without caches", async () => {
    installFakeCaches();
    vi.stubGlobal("caches", undefined);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await loadOffline(1);
    await enableSource(playlistSource(1, [track(1)]));
    await syncOffline();
    await disableSource("playlist:1");
    await clearOffline();
    expect(await saveTrack(track(1))).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(offlineSupported()).toBe(false);
    expect(useOffline.getState().sources).toEqual([]);
  });

  it("does nothing when another tab holds the sync lock", async () => {
    installFakeCaches();
    const request = vi.fn(
      async (
        _name: string,
        _options: { ifAvailable: boolean },
        callback: (lock: Lock | null) => Promise<void>,
      ) => callback(null),
    );
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request },
    });
    const fetchMock = stubFetch({
      "GET /api/playlists/11": () => jsonResponse(playlistDetail(11, "Eleven", [track(1)])),
      "GET /api/tracks/1/stream": () => audioResponse(10),
    });
    await loadOffline(1);
    await writeState({
      version: 1,
      user_id: 1,
      sources: [playlistSource(11)],
      bytes: {},
    });
    await loadOffline(1);

    await syncOffline();

    expect(request).toHaveBeenCalledWith(
      "bs-offline-sync",
      { ifAvailable: true },
      expect.any(Function),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useOffline.getState().status).toBe("idle");
  });
});

describe("covers", () => {
  it("loads the new cover of a song that is here, and only then", async () => {
    let item = track(1, { cover_id: "first000001", has_cover: true });
    const loaded: string[] = [];
    const cover = (id: string) => () => {
      loaded.push(id);
      return coverResponse();
    };
    installFakeCaches();
    stubFetch({
      "GET /api/playlists/5": () => jsonResponse(playlistDetail(5, "P", [item])),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
      "GET /api/covers/first000001": cover("first"),
      "GET /api/covers/second00002": cover("second"),
    });
    await loadOffline(1);
    await enableSource(playlistSource(5));
    expect(loaded).toEqual(["first", "first"]);
    await syncOffline();
    item = { ...item, cover_id: "second00002" };
    await syncOffline();
    await syncOffline();
    expect(loaded).toEqual(["first", "first", "second", "second"]);
  });
});

describe("albums and single tracks", () => {
  const album = {
    id: 9,
    title: "New title",
    year: 2020,
    artist: { id: 1, name: "Artist" },
    track_count: 2,
    cover_youtube_id: null,
    favorite: false,
  };

  it("follow the library, and all single tracks need one request", async () => {
    installFakeCaches();
    useOffline.setState({
      userId: 1,
      sources: [
        { key: "album:9", type: "album", id: 9, name: "Old title", tracks: [track(1)] },
        { key: "track:3", type: "track", id: 3, name: "Track 3", tracks: [track(3)] },
        { key: "track:4", type: "track", id: 4, name: "Track 4", tracks: [track(4)] },
      ],
      available: new Set(["vid4"]),
    });
    const fetchMock = stubFetch({
      "GET /api/albums/9": () => jsonResponse({ ...album, tracks: [track(1), track(2)], duration_s: 360 }),
      "GET /api/tracks": () => jsonResponse({ items: [track(3, { title: "Renamed" })], next_cursor: null }),
      "GET /api/playlists": () => jsonResponse([]),
      "GET /api/tracks/1/stream": () => audioResponse(10),
      "GET /api/tracks/2/stream": () => audioResponse(10),
      "GET /api/tracks/3/stream": () => audioResponse(10),
    });
    await syncOffline();

    const { sources, available, status } = useOffline.getState();
    expect(sources.map(({ key, name }) => [key, name])).toEqual([
      ["album:9", "New title"],
      ["track:3", "Renamed"],
    ]);
    expect(sources[0]?.album).toEqual(album);
    // Track 4 was deleted on the server.
    expect([...available].sort()).toEqual(["vid1", "vid2", "vid3"]);
    expect(status).toBe("idle");
    expect(requestsTo(fetchMock, "/api/tracks?ids=")).toBe(1);
  });

  it("an album that is gone is removed, a track of two sources stays while one wants it", async () => {
    installFakeCaches();
    useOffline.setState({
      userId: 1,
      sources: [
        { key: "album:9", type: "album", id: 9, name: "Album", tracks: [track(1), track(2)] },
        { key: "track:1", type: "track", id: 1, name: "Track 1", tracks: [track(1)] },
      ],
      available: new Set(["vid1", "vid2"]),
    });
    stubFetch({
      "GET /api/albums/9": () => errorResponse(404, "album_not_found"),
      "GET /api/tracks": () => jsonResponse({ items: [track(1)], next_cursor: null }),
    });
    await syncOffline();
    expect(useOffline.getState().sources.map(({ key }) => key)).toEqual(["track:1"]);
    expect([...useOffline.getState().available]).toEqual(["vid1"]);
  });

  it("wait in the offline mode without a request", async () => {
    installFakeCaches();
    const fetchMock = stubFetch({});
    useConnection.setState({ online: false, offlineMode: true });
    useOffline.setState({ userId: 1 });
    await enableSource({ key: "track:1", type: "track", id: 1, name: "Track 1", tracks: [track(1)] });
    expect(useOffline.getState().status).toBe("paused");
    expect(fetchMock).not.toHaveBeenCalled();
    useConnection.setState({ online: true, offlineMode: false });
  });
});
