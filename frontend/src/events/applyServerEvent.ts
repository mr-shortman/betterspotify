import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { Job, JobDetail, ServerEvent, SpotifyImport, SpotifyImportDetail } from "../lib/types";

function trackKeys(trackId: number): QueryKey[] {
  return [
    ["tracks"],
    ["track", trackId],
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
  ];
}

export function applyServerEvent(
  queryClient: QueryClient,
  event: ServerEvent,
  scheduleInvalidate: (keys: QueryKey[]) => void,
): void {
  if (event.type === "job") {
    const job = event.data;
    queryClient.setQueriesData<Job[]>({ queryKey: ["jobs"] }, (current) => {
      if (!current) return current;
      if (current.some((item) => item.id === job.id)) {
        return current.map((item) => (item.id === job.id ? job : item));
      }
      return [job, ...current];
    });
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

  if (event.type === "devices") {
    scheduleInvalidate([["devices"], ["outputs"], ["bridges"]]);
    return;
  }

  // The player session is applied by `player/session.ts`, not through queries.
  if (event.type !== "track") return;
  scheduleInvalidate(trackKeys(event.data.id));
}
