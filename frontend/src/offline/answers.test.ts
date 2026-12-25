import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import type { Album, AlbumDetail, ArtistDetail, HomeData, Page, Playlist, SearchResult, Track } from "../lib/types";
import { installFakeCaches } from "../test/fakeCaches";
import { fakeTrack } from "../test/fakePlayerServer";
import type { OfflineSource } from "./files";
import { useOffline } from "./store";

const track = (id: number, overrides: Partial<Track> = {}): Track => ({ ...fakeTrack(id), ...overrides });
const queen = { id: 10, name: "Queen" };
const opera = { id: 20, title: "A Night at the Opera" };
const rhapsody = track(1, { title: "Bohemian Rhapsody", artist: queen, album: opera, added_at: "2026-01-03T00:00:00Z" });
const friend = track(2, { title: "You're My Best Friend", artist: queen, album: opera, added_at: "2026-01-02T00:00:00Z" });
const single = track(3, { title: "Africa", artist: { id: 11, name: "Toto" }, added_at: "2026-01-01T00:00:00Z" });
const missing = track(4, { title: "Love of My Life", artist: queen, album: opera });

const album: Album = {
  id: 20,
  title: opera.title,
  year: 1975,
  artist: queen,
  track_count: 3,
  cover_youtube_id: null,
  favorite: true,
};
const playlist = { id: 5, name: "Road trip", updated_at: "x" } as Playlist;

const sources: OfflineSource[] = [
  { key: "album:20", type: "album", id: 20, name: album.title, tracks: [rhapsody, friend, missing], album },
  { key: "track:3", type: "track", id: 3, name: single.title, tracks: [single] },
  { key: "playlist:5", type: "playlist", id: 5, name: playlist.name, tracks: [single, missing], playlist },
];

const titles = (tracks: Track[]) => tracks.map((item) => item.title);

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => Promise.reject(new TypeError("network")));
  vi.stubGlobal("fetch", fetchMock);
  useConnection.setState({ online: false, offlineMode: true });
  useOffline.setState({
    userId: 1,
    sources,
    available: new Set([rhapsody, friend, single].map((item) => item.youtube_id)),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  useConnection.setState({ online: true, offlineMode: false });
  useOffline.setState({ userId: null, sources: [], available: new Set() });
});

describe("pages in the offline mode", () => {
  it("get their answers from the downloads and ask nobody", async () => {
    expect(titles((await api.get<Page<Track>>("/api/tracks?sort=title&order=asc&limit=2")).items)).toEqual([
      "Africa",
      "Bohemian Rhapsody",
    ]);
    const second = await api.get<Page<Track>>("/api/tracks?sort=title&order=asc&limit=2&cursor=2");
    expect(titles(second.items)).toEqual(["You're My Best Friend"]);
    expect(second.next_cursor).toBeNull();

    const albums = await api.get<Album[]>("/api/albums");
    expect(albums.map(({ title, favorite }) => [title, favorite])).toEqual([[opera.title, true]]);
    const detail = await api.get<AlbumDetail>("/api/albums/20");
    expect(titles(detail.tracks)).toEqual(["Bohemian Rhapsody", "You're My Best Friend", "Love of My Life"]);

    const artist = await api.get<ArtistDetail>("/api/artists/10");
    expect(artist).toMatchObject({ name: "Queen", track_count: 2 });
    expect(artist.albums).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("search with typos in what is here", async () => {
    const found = await api.get<SearchResult>(`/api/search?q=${encodeURIComponent("bohemain rapsody")}`);
    expect(titles(found.tracks)).toEqual(["Bohemian Rhapsody"]);
    expect((await api.get<SearchResult>("/api/search?q=road")).playlists).toEqual([playlist]);
  });

  it("make an album of single songs whose album is not downloaded", async () => {
    useOffline.setState({ sources: [{ key: "track:1", type: "track", id: 1, name: "", tracks: [rhapsody] }] });
    expect(await api.get<Album[]>("/api/albums")).toMatchObject([{ id: 20, title: opera.title, artist: queen, track_count: 1 }]);
  });

  it("prefer what the service worker kept, and leave out what cannot be played on the home page", async () => {
    const fake = installFakeCaches();
    const cache = await fake.open("bs-api");
    await cache.put("/api/playlists/5", new Response(JSON.stringify({ name: "Road trip", entries: [] })));
    const albums = [{ id: 20 }, { id: 99 }];
    const last = {
      recent: [
        { type: "playlist", playlist },
        { type: "playlist", playlist: { id: 99 } },
        ...albums.map((album) => ({ type: "album", album })),
        { type: "radio", radio: { seed_track_id: single.id, seed: single } },
        { type: "track", track: missing },
        { type: "track", track: single },
      ],
      recent_artists: [queen, { id: 99, name: "Elsewhere" }],
      similar: [
        { seed: missing, tracks: [missing, single] },
        { seed: single, tracks: [missing] },
      ],
      albums,
      radio_songs: [single],
    };
    await cache.put("/api/home", new Response(JSON.stringify(last)));
    expect(await api.get("/api/playlists/5")).toEqual({ name: "Road trip", entries: [] });

    const home = await api.get<HomeData>("/api/home");
    expect(home.recent.map(({ type }) => type)).toEqual(["playlist", "album", "track"]);
    expect(home.recent_artists).toEqual([queen]);
    expect(home.similar.map(({ tracks }) => titles(tracks))).toEqual([["Africa"]]);
    expect(home.albums).toEqual([{ id: 20 }]);
    expect([...home.unheard, ...home.rediscover, ...home.radio_songs]).toEqual([]);
    expect(titles(home.recently_added)).toEqual(["Bohemian Rhapsody", "You're My Best Friend", "Africa"]);
    expect(home.playlists).toEqual([playlist]);
  });

  it("fail for what is not on this device, and for every change", async () => {
    await expect(api.get("/api/albums/99")).rejects.toMatchObject({ code: "offline" });
    await expect(api.get("/api/ytmusic/search?q=x")).rejects.toMatchObject({ code: "offline" });
    await expect(api.put("/api/likes/1")).rejects.toMatchObject({ code: "offline" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("pages without a connection", () => {
  it("get the downloads only when the server is really gone", async () => {
    useConnection.setState({ online: true, offlineMode: false });
    expect(await api.get<Album[]>("/api/albums")).toHaveLength(1);
    expect(useConnection.getState().online).toBe(false);

    fetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/health") return new Response(null, { status: 200 });
      throw new TypeError("network");
    });
    await expect(api.get("/api/albums")).rejects.toMatchObject({ code: "offline" });
  });
});
