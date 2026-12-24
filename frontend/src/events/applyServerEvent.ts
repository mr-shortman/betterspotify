import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { clientId } from "../lib/clientId";
import type {
  ChangedEvent,
  Job,
  JobDetail,
  Me,
  ServerEvent,
  SpotifyImport,
  SpotifyImportDetail,
} from "../lib/types";
import { usePlayer } from "../player/store";
import { TOPIC_KEYS } from "./topics";

function trackKeys(trackId: number): QueryKey[] {
  return TOPIC_KEYS.library.map((key) => (key[0] === "track" ? ["track", trackId] : key));
}

/** The same data with the heart of one track set; parts without the track stay the same object. */
function withLiked<T>(data: T, trackId: number, liked: boolean): T {
  if (Array.isArray(data)) {
    const next: unknown[] = data.map((item) => withLiked(item as unknown, trackId, liked));
    return next.some((item, index) => item !== data[index]) ? (next as T) : data;
  }
  if (typeof data !== "object" || data === null) return data;
  if ("youtube_id" in data && "liked" in data && "id" in data && data.id === trackId) {
    return data.liked === liked ? data : { ...data, liked };
  }
  const entries = Object.entries(data).map(
    ([name, value]) => [name, withLiked(value as unknown, trackId, liked)] as const,
  );
  const same = entries.every(([name, value]) => value === (data as Record<string, unknown>)[name]);
  return same ? data : (Object.fromEntries(entries) as T);
}

function applyChanged(
  queryClient: QueryClient,
  event: ChangedEvent,
  scheduleInvalidate: (keys: QueryKey[]) => void,
): void {
  switch (event.topic) {
    case "likes": {
      const { track_id: trackId, liked, by } = event;
      if (by === clientId) return; // `useLikeTrack` has done it
      usePlayer.getState().updateLiked(trackId, liked);
      queryClient.setQueriesData(
        { predicate: (query) => TOPIC_KEYS.likes.some((key) => key[0] === query.queryKey[0]) },
        (data: unknown) => withLiked(data, trackId, liked),
      );
      scheduleInvalidate([["likes"]]);
      return;
    }
    case "me":
      // The answer of the PATCH is already shown here.
      if (event.by !== clientId) scheduleInvalidate(TOPIC_KEYS.me);
      return;
    case "playlists":
      scheduleInvalidate([["playlists"], ["playlist", event.playlist_id], ["home"]]);
      return;
    default:
      scheduleInvalidate(TOPIC_KEYS[event.topic]);
  }
}

/** Admins hear of the jobs of all users, and an archived job leaves the list of the others. */
function isListed(queryClient: QueryClient, [, list]: QueryKey, job: Job): boolean {
  if (list === "all") return true;
  const me = queryClient.getQueryData<Me>(["me"]);
  return (me === undefined || me.id === job.user.id) && (job.archived_at !== null) === (list === "archive");
}

function withJob(jobs: Job[], job: Job, listed: boolean): Job[] {
  if (!listed) return jobs.filter((item) => item.id !== job.id);
  if (!jobs.some((item) => item.id === job.id)) return [job, ...jobs];
  return jobs.map((item) => (item.id === job.id ? job : item));
}

export function applyServerEvent(
  queryClient: QueryClient,
  event: ServerEvent,
  scheduleInvalidate: (keys: QueryKey[]) => void,
): void {
  if (event.type === "job") {
    const job = event.data;
    for (const [key, current] of queryClient.getQueriesData<Job[]>({ queryKey: ["jobs"] })) {
      if (current) queryClient.setQueryData(key, withJob(current, job, isListed(queryClient, key, job)));
    }
    queryClient.setQueryData<JobDetail | undefined>(["job", job.id], (current) => {
      if (!current) return current;
      return { ...current, ...job, items: current.items };
    });
    return;
  }

  if (event.type === "job_item") {
    const { job_id: jobId, item } = event.data;
    const current = queryClient.getQueryData<JobDetail>(["job", jobId]);
    if (!current) return;
    queryClient.setQueryData<JobDetail>(["job", jobId], {
      ...current,
      items: current.items.map((existing) => (existing.id === item.id ? item : existing)),
    });
    return;
  }

  if (event.type === "spotify_import") {
    const imp = event.data;
    queryClient.setQueriesData<SpotifyImport[]>({ queryKey: ["spotify-imports"] }, (current) => {
      if (!current) return current;
      if (current.some((item) => item.id === imp.id)) {
        return current.map((item) => (item.id === imp.id ? imp : item));
      }
      return [imp, ...current];
    });
    const detail = queryClient.getQueryData<SpotifyImportDetail>(["spotify-import", imp.id]);
    if (detail) {
      queryClient.setQueryData<SpotifyImportDetail>(["spotify-import", imp.id], {
        ...detail,
        ...imp,
        tracks: detail.tracks,
      });
    }
    return;
  }

  if (event.type === "spotify_import_track") {
    const { import_id: importId, track } = event.data;
    const current = queryClient.getQueryData<SpotifyImportDetail>(["spotify-import", importId]);
    if (!current) return;
    queryClient.setQueryData<SpotifyImportDetail>(["spotify-import", importId], {
      ...current,
      tracks: current.tracks.map((existing) => (existing.id === track.id ? track : existing)),
    });
    return;
  }

  if (event.type === "changed") {
    applyChanged(queryClient, event.data, scheduleInvalidate);
    return;
  }

  // The player session is applied by `player/session.ts`, not through queries.
  if (event.type !== "track") return;
  // Waiting uploads compare against the current source, recording id and visibility.
  scheduleInvalidate([...trackKeys(event.data.id), ["uploads"]]);
}
