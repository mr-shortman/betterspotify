import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { Job, JobDetail, ServerEvent } from "../lib/types";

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

  scheduleInvalidate(trackKeys(event.data.id));
}
