/** What the "Downloads" button shows: how many tracks are still loading and whether something waits for the user. */
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { Job, SpotifyImport } from "../lib/types";
import { useUploads } from "./useUploads";

/** Failed downloads ask for attention this long; later they are history. */
const ATTENTION_MS = 7 * 24 * 60 * 60 * 1000;

export function isActive(job: Job): boolean {
  return job.status === "queued" || job.status === "running";
}

export function needsAttention(job: Job, now: number = Date.now()): boolean {
  return !isActive(job) && job.failed > 0 && now - new Date(job.created_at).getTime() < ATTENTION_MS;
}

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
  return {
    loading: jobs
      .filter(isActive)
      .reduce((sum, job) => sum + Math.max(0, job.total - job.done - job.failed - job.skipped), 0),
    attention:
      uploads.length > 0 ||
      spotify.some((item) => item.status === "review") ||
      jobs.some((job) => needsAttention(job)),
  };
}
