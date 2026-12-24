/** What the "Downloads" button shows: how many tracks are still loading and whether something waits for the user. */
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { Job, SpotifyImport } from "../lib/types";
import { usePendingUpgrades, useUploads } from "./useUploads";

export function isActive(job: Job): boolean {
  return job.status === "queued" || job.status === "running";
}

/** Songs are missing until the user tries again, archives or deletes the import. */
export function needsAttention(job: Job): boolean {
  return !isActive(job) && job.unresolved > 0;
}

/** Without the archive. */
export function useMyJobs() {
  return useQuery({
    queryKey: ["jobs", "mine"],
    queryFn: () => api.get<Job[]>("/api/import/jobs?scope=mine"),
  });
}

export function useSpotifyImports() {
  return useQuery({
    queryKey: ["spotify-imports"],
    queryFn: () => api.get<SpotifyImport[]>("/api/spotify-imports"),
  });
}

export function useImportActivity(): { loading: number; attention: boolean } {
  const jobs = useMyJobs().data ?? [];
  const spotify = useSpotifyImports().data ?? [];
  const uploads = useUploads().data ?? [];
  const pending = usePendingUpgrades().data ?? 0;
  return {
    loading: jobs
      .filter(isActive)
      .reduce((sum, job) => sum + Math.max(0, job.total - job.done - job.failed - job.skipped), 0),
    attention:
      uploads.length > 0 || pending > 0 ||
      spotify.some((item) => item.status === "review") ||
      jobs.some(needsAttention),
  };
}
