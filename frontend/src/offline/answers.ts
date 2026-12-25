/**
 * What the pages show without a connection: answers to GET requests of `/api`, made from the downloads of this device
 * and from what the service worker kept. The pages do not know the difference. Lists only contain what is on the
 * device; a playlist, an album and the liked songs are complete, with the missing songs grayed out.
 */
import type {
  Album,
  AlbumDetail,
  Artist,
  ArtistDetail,
  HomeData,
  Page,
  Playlist,
  PlaylistDetail,
  RecentItem,
  SearchResult,
  Track,
  TrackPlaylist,
} from "../lib/types";
import { filterByText } from "../lib/text";
import type { OfflineSource } from "./files";
import { useOffline, waitForOffline } from "./store";
import { coverId } from "../tracks/coverId";

/** As in `pwaCaching.ts`. */
const API_CACHE = "bs-api";
const PAGE_SIZE = 50;
const SEARCH_LIMIT = 20;
const HOME_LIMIT = 20;

/** The last answer the service worker kept, without asking it. */
async function cachedAnswer<T>(path: string): Promise<T | undefined> {
  try {
    if (typeof caches === "undefined") return undefined;
    const cache = await caches.open(API_CACHE);
    const response = await cache.match(path, { ignoreVary: true });
    return response?.ok ? ((await response.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

function seconds(tracks: Track[]): number {
  return tracks.reduce((sum, track) => sum + (track.duration_s ?? 0), 0);
}

function group<T>(items: Iterable<T>, keyOf: (item: T) => number | null): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === null) continue;
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export class DownloadedLibrary {
  /** Everything that can be played, each track once. */
  readonly tracks: Track[];

  constructor(
    private readonly sources: OfflineSource[],
    available: ReadonlySet<string>,
    private readonly userId: number | null = null,
  ) {
    const byId = new Map<number, Track>();
    for (const source of sources) {
      for (const track of source.tracks) {
        if (track.status === "ready" && available.has(track.youtube_id) && !byId.has(track.id)) byId.set(track.id, track);
      }
    }
    this.tracks = [...byId.values()];
  }

  get playlists(): Playlist[] {
    return this.sources.flatMap(({ playlist }) => (playlist ? [playlist] : []));
  }

  private source(key: string): OfflineSource | undefined {
    return this.sources.find((source) => source.key === key);
  }

  get liked(): Track[] | undefined {
    return this.source("liked")?.tracks;
  }

  playlist(id: number): PlaylistDetail | undefined {
    const source = this.source(`playlist:${id}`);
    if (!source?.playlist) return undefined;
    const entries = source.tracks.map((track, position) => ({
      track,
      position,
      added_by: null,
      added_at: track.added_at,
      // Who added a song to a playlist of somebody else is not known here.
      can_remove: source.playlist?.is_owner ?? false,
    }));
    return { ...source.playlist, entries };
  }

  /** Downloaded albums as the server described them, others from the tracks that are here. */
  get albums(): AlbumDetail[] {
    const albums = new Map<number, AlbumDetail>();
    for (const { album, tracks } of this.sources) {
      if (album) albums.set(album.id, { ...album, tracks, duration_s: seconds(tracks) });
    }
    for (const [id, tracks] of group(this.tracks, (track) => track.album?.id ?? null)) {
      const [first] = tracks;
      if (albums.has(id) || !first?.album) continue;
      albums.set(id, {
        id,
        title: first.album.title,
        year: tracks.find((track) => track.year !== null)?.year ?? null,
        artist: first.artist,
        track_count: tracks.length,
        cover_youtube_id: tracks.map(coverId).find((id) => id !== null) ?? null,
        favorite: false,
        tracks,
        duration_s: seconds(tracks),
      });
    }
    return [...albums.values()];
  }

  get artists(): Artist[] {
    return [...group(this.tracks, (track) => track.artist.id)].map(([id, tracks]) => ({
      id,
      name: tracks[0]?.artist.name ?? "",
      track_count: tracks.length,
    }));
  }

  artist(id: number): ArtistDetail | undefined {
    const tracks = this.tracks.filter((track) => track.artist.id === id);
    const albums = this.albums;
    const own = albums.filter((album) => album.artist.id === id);
    const name = tracks[0]?.artist.name ?? own[0]?.artist.name;
    if (name === undefined) return undefined;
    return {
      id,
      name,
      track_count: tracks.length,
      albums: own,
      appears_on: albums.filter((album) => album.artist.id !== id && album.tracks.some((track) => track.artist.id === id)),
      tracks,
      duration_s: seconds(tracks),
    };
  }

  /** `GET /api/tracks` with its sorting, filters and pages; `ids` belongs to the player, which has its own way. */
  trackPage(params: URLSearchParams): Page<Track> | undefined {
    if (params.has("ids") || params.has("q")) return undefined;
    const mine = params.get("added_by") === "me";
    const tracks = this.tracks.filter((track) => !mine || track.added_by?.id === this.userId);
    const direction = params.get("order") === "asc" ? 1 : -1;
    const compare: Record<string, (a: Track, b: Track) => number> = {
      title: (a, b) => a.title.localeCompare(b.title),
      artist: (a, b) => a.artist.name.localeCompare(b.artist.name),
      album: (a, b) => (a.album?.title ?? "").localeCompare(b.album?.title ?? ""),
      duration: (a, b) => (a.duration_s ?? 0) - (b.duration_s ?? 0),
      added_at: (a, b) => Date.parse(a.added_at) - Date.parse(b.added_at),
    };
    const by = compare[params.get("sort") ?? "added_at"] ?? compare.added_at!;
    tracks.sort((a, b) => direction * (by(a, b) || a.id - b.id));
    const start = Number(params.get("cursor") ?? 0);
    const end = start + Number(params.get("limit") ?? PAGE_SIZE);
    return { items: tracks.slice(start, end), next_cursor: end < tracks.length ? String(end) : null };
  }

  search(query: string): SearchResult {
    const find = <T>(items: T[], fields: (item: T) => (string | undefined)[]) =>
      query.trim() === "" ? [] : filterByText(items, query, fields).slice(0, SEARCH_LIMIT);
    return {
      youtube: null,
      tracks: find(this.tracks, (track) => [track.title, track.artist.name, track.album?.title]),
      artists: find(this.artists, (artist) => [artist.name]),
      albums: find<Album>(this.albums, (album) => [album.title]),
      playlists: find(this.playlists, (playlist) => [playlist.name]),
    };
  }

  /** The rows of the last visit, as far as they are here; one from before 2026-12-25 has fewer of them. */
  home(last: Partial<HomeData> | undefined): HomeData {
    const here = new Set(this.tracks.map((track) => track.id));
    const only = (tracks: Track[] = []) => tracks.filter((track) => here.has(track.id));
    const lists = new Set(this.playlists.map((playlist) => playlist.id));
    const albums = new Set(this.albums.map((album) => album.id));
    const artists = new Set(this.tracks.map((track) => track.artist.id));
    // A radio needs the server.
    const opens = (item: RecentItem) =>
      (item.type === "playlist" && lists.has(item.playlist.id)) ||
      (item.type === "album" && albums.has(item.album.id)) ||
      (item.type === "liked" && this.liked !== undefined) ||
      (item.type === "track" && here.has(item.track.id));
    const added = [...this.tracks].sort((a, b) => Date.parse(b.added_at) - Date.parse(a.added_at));
    return {
      recent: last?.recent?.filter(opens) ?? [],
      recent_artists: last?.recent_artists?.filter((artist) => artists.has(artist.id)) ?? [],
      recently_added: added.slice(0, HOME_LIMIT),
      playlists: this.playlists,
      rediscover: only(last?.rediscover),
      similar: (last?.similar ?? [])
        .map(({ seed, tracks }) => ({ seed, tracks: only(tracks) }))
        .filter(({ tracks }) => tracks.length > 0),
      albums: last?.albums?.filter((album) => albums.has(album.id)) ?? [],
      unheard: only(last?.unheard),
      radio_songs: [],
    };
  }
}

/** `GET /api/tracks/{id}/playlists`, as far as this device knows what the playlists contain. */
async function playlistsWith(trackId: number): Promise<TrackPlaylist[] | undefined> {
  const playlists = (await offlineAnswer("/api/playlists?scope=library")) as Playlist[] | undefined;
  if (playlists === undefined) return undefined;
  const result: TrackPlaylist[] = [];
  for (const { id } of playlists) {
    const detail = (await offlineAnswer(`/api/playlists/${id}`)) as PlaylistDetail | undefined;
    const entry = detail?.entries.find(({ track }) => track.id === trackId);
    if (entry) result.push({ playlist_id: id, can_remove: entry.can_remove });
  }
  return result;
}

/** `undefined` when this device cannot answer. */
export async function offlineAnswer(path: string): Promise<unknown> {
  // The layout begins to load the downloads after the first page has already asked.
  await Promise.resolve();
  await waitForOffline();
  const { sources, available, userId } = useOffline.getState();
  const ofTrack = /^\/api\/tracks\/(\d+)\/playlists$/.exec(path);
  if (ofTrack !== null) return playlistsWith(Number(ofTrack[1]));
  const library = new DownloadedLibrary(sources, available, userId);
  const url = new URL(path, "http://localhost");
  const [, resource, id] = /^\/api\/(\w+)(?:\/(\d+))?$/.exec(url.pathname) ?? [];
  switch (id === undefined ? resource : `${resource}/`) {
    case "home":
      return library.home(await cachedAnswer<Partial<HomeData>>(path));
    case "tracks":
      return library.trackPage(url.searchParams);
    case "albums":
      return library.albums;
    case "albums/":
      return library.albums.find((album) => album.id === Number(id));
    case "artists":
      return library.artists;
    case "artists/":
      return library.artist(Number(id));
    case "search":
      return library.search(url.searchParams.get("q") ?? "");
    case "likes":
      return (await cachedAnswer<Track[]>(path)) ?? library.liked;
    case "playlists/":
      return (await cachedAnswer<PlaylistDetail>(path)) ?? library.playlist(Number(id));
    case "playlists":
      return (
        (await cachedAnswer<Playlist[]>(path)) ?? (url.searchParams.get("scope") === "library" ? library.playlists : undefined)
      );
    default:
      return url.pathname.startsWith("/api/auth/") ? cachedAnswer(path) : undefined;
  }
}
