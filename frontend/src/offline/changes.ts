/**
 * Changes made without a connection: how they wait and what the pages show meanwhile. Pure, on the JSON of the API, so
 * that every answer can be corrected no matter where it came from. The Android and the iOS app do the same
 * (`Changes.kt`, `Changes.swift`); all three run the cases of `shared/change-cases.json`.
 *
 * A playlist made here has a negative id until the server gives it one.
 */
import type { Playlist, PlaylistDetail, PlaylistEntry, Track, TrackPlaylist, Visibility } from "../lib/types";

export type PlaylistFields = { name?: string; description?: string; visibility?: Visibility };

export type ChangeContent =
  | { type: "like"; track: Track; liked: boolean }
  | { type: "add"; playlist_id: number; track: Track }
  | { type: "remove"; playlist_id: number; track_id: number }
  | { type: "order"; playlist_id: number; track_ids: number[] }
  | { type: "create"; playlist_id: number; playlist: Playlist }
  | { type: "edit"; playlist_id: number; fields: PlaylistFields }
  | { type: "delete"; playlist_id: number };

export type Change = { uid: string; at: string } & ChangeContent;

function isAbout(change: Change, playlistId: number, trackId: number): change is Change & { type: "add" | "remove" } {
  return (
    (change.type === "add" && change.playlist_id === playlistId && change.track.id === trackId) ||
    (change.type === "remove" && change.playlist_id === playlistId && change.track_id === trackId)
  );
}

/** `change` behind what waits already. What it makes pointless goes. */
export function withChange(waiting: Change[], change: Change): Change[] {
  switch (change.type) {
    case "like":
      return [...waiting.filter((other) => other.type !== "like" || other.track.id !== change.track.id), change];
    case "add": {
      const last = waiting.findLast((other) => isAbout(other, change.playlist_id, change.track.id));
      return last?.type === "add" ? waiting : [...waiting, change];
    }
    case "remove":
      return [...waiting.filter((other) => !isAbout(other, change.playlist_id, change.track_id)), change];
    case "order":
      return [
        ...waiting.filter((other) => other.type !== "order" || other.playlist_id !== change.playlist_id),
        change,
      ];
    case "delete": {
      const rest = waiting.filter((other) => other.type === "like" || other.playlist_id !== change.playlist_id);
      const unknown = waiting.some((other) => other.type === "create" && other.playlist_id === change.playlist_id);
      return unknown ? rest : [...rest, change];
    }
    default:
      return [...waiting, change];
  }
}

/** `current` in the order of `wanted`; what others added since stays at the end. */
export function mergedOrder(wanted: number[], current: number[]): number[] {
  const known = new Set(wanted);
  const there = new Set(current);
  return [...wanted.filter((id) => there.has(id)), ...current.filter((id) => !known.has(id))];
}

function withLikes(value: unknown, likes: ReadonlyMap<number, boolean>): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => withLikes(item, likes));
  const data = value as Record<string, unknown>;
  if ("youtube_id" in data && "liked" in data) {
    const liked = likes.get(data.id as number);
    return liked === undefined ? data : { ...data, liked };
  }
  return Object.fromEntries(Object.entries(data).map(([name, item]) => [name, withLikes(item, likes)]));
}

function likedSongs(songs: Track[], changes: Change[]): Track[] {
  let result = songs;
  for (const change of changes) {
    if (change.type !== "like") continue;
    const known = result.some((song) => song.id === change.track.id);
    if (!change.liked) result = result.filter((song) => song.id !== change.track.id);
    else if (!known) result = [change.track, ...result];
  }
  return result;
}

/** Null: it does not exist any more. */
function playlistDetail(answer: PlaylistDetail | undefined, id: number, changes: Change[]): PlaylistDetail | null {
  let detail = answer;
  for (const change of changes) {
    if (change.type === "like" || change.playlist_id !== id) continue;
    if (change.type === "delete") return null;
    if (change.type === "create") detail = { ...change.playlist, entries: [] };
    if (detail === undefined) continue;
    if (change.type === "edit") detail = { ...detail, ...change.fields };
    else if (change.type !== "create") detail = withEntries(detail, change);
  }
  return detail ?? null;
}

function withEntries(
  detail: PlaylistDetail,
  change: Change & { type: "add" | "remove" | "order" },
): PlaylistDetail {
  let entries = detail.entries;
  if (change.type === "add") {
    if (entries.some((entry) => entry.track.id === change.track.id)) return detail;
    const entry: PlaylistEntry = {
      track: change.track,
      position: entries.length,
      added_by: null,
      added_at: change.at,
      can_remove: true,
    };
    entries = [...entries, entry];
  } else if (change.type === "remove") {
    entries = entries.filter((entry) => entry.track.id !== change.track_id);
  } else {
    const byId = new Map(entries.map((entry) => [entry.track.id, entry]));
    const order = mergedOrder(change.track_ids, [...byId.keys()]);
    entries = order.flatMap((trackId) => byId.get(trackId) ?? []);
  }
  return {
    ...detail,
    entries: entries.map((entry, position) => ({ ...entry, position })),
    track_count: entries.length,
    duration_s: entries.reduce((sum, { track }) => sum + (track.duration_s ?? 0), 0),
  };
}

/** `complete`: the list has every playlist of the user, so new ones belong into it. */
function playlistList(answer: Playlist[], changes: Change[], complete: boolean): Playlist[] {
  let list = answer;
  for (const change of changes) {
    if (change.type === "like" || change.type === "order") continue;
    if (change.type === "create") {
      if (complete) list = [change.playlist, ...list];
    } else if (change.type === "delete") {
      list = list.filter((playlist) => playlist.id !== change.playlist_id);
    } else {
      list = list.map((playlist) => {
        if (playlist.id !== change.playlist_id) return playlist;
        if (change.type === "edit") return { ...playlist, ...change.fields };
        // Whether the song was in it is not known here; the number may be wrong until there is a connection.
        if (change.type === "remove") return { ...playlist, track_count: Math.max(0, playlist.track_count - 1) };
        return {
          ...playlist,
          track_count: playlist.track_count + 1,
          duration_s: playlist.duration_s + (change.track.duration_s ?? 0),
        };
      });
    }
  }
  return list;
}

function playlistsOf(trackId: number, answer: TrackPlaylist[], changes: Change[]): TrackPlaylist[] {
  let list = answer;
  for (const change of changes) {
    if (change.type === "like") continue;
    const others = list.filter((entry) => entry.playlist_id !== change.playlist_id);
    if (change.type === "delete" || (change.type === "remove" && change.track_id === trackId)) list = others;
    else if (change.type === "add" && change.track.id === trackId && others.length === list.length) {
      list = [...list, { playlist_id: change.playlist_id, can_remove: true }];
    }
  }
  return list;
}

type WithPlaylists = { playlists?: Playlist[]; recent?: { type: string; playlist?: Playlist }[] };

/** What a page shows for `path` when the server answered `answer` and `changes` still wait. */
export function withChanges(path: string, answer: unknown, changes: Change[]): unknown {
  if (changes.length === 0) return answer;
  const url = new URL(path, "http://localhost");
  const [, resource, id, part] = /^\/api\/(\w+)(?:\/(-?\d+))?(?:\/(\w+))?$/.exec(url.pathname) ?? [];
  let result = answer;
  if (resource === "playlists" && id !== undefined && part === undefined) {
    result = playlistDetail(answer as PlaylistDetail | undefined, Number(id), changes) ?? undefined;
  } else if (answer === undefined) {
    return undefined;
  } else if (resource === "likes" && id === undefined) {
    result = likedSongs(answer as Track[], changes);
  } else if (resource === "playlists" && id === undefined) {
    result = playlistList(answer as Playlist[], changes, url.searchParams.get("scope") !== "discover");
  } else if (resource === "tracks" && part === "playlists") {
    result = playlistsOf(Number(id), answer as TrackPlaylist[], changes);
  } else if (resource === "home" || resource === "search") {
    const page = answer as WithPlaylists;
    const deleted = new Set(changes.flatMap((change) => (change.type === "delete" ? [change.playlist_id] : [])));
    result = {
      ...page,
      ...(page.playlists && { playlists: playlistList(page.playlists, changes, resource === "home") }),
      ...(page.recent && { recent: page.recent.filter(({ playlist }) => !playlist || !deleted.has(playlist.id)) }),
    };
  }
  const likes = new Map(changes.flatMap((change) => (change.type === "like" ? [[change.track.id, change.liked]] : [])));
  return likes.size === 0 ? result : withLikes(result, likes);
}
