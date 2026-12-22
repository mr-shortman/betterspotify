/** What the user can do with import jobs (SPEC §3.11). */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { Job, JobDetail } from "../lib/types";

export function useJobActions(job: Job) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["jobs"] });
  const setDetail = (detail: JobDetail) => queryClient.setQueryData(["job", job.id], detail);
  const url = `/api/import/jobs/${job.id}`;
  return {
    retry: useMutation({
      mutationFn: () => api.post<JobDetail>(`${url}/retry`),
      onSuccess: setDetail,
      onSettled: refresh,
    }),
    cancel: useMutation({
      mutationFn: () => api.post<JobDetail>(`${url}/cancel`),
      onSuccess: setDetail,
      onSettled: refresh,
    }),
    archive: useMutation({ mutationFn: () => api.post<void>(`${url}/archive`), onSettled: refresh }),
    remove: useMutation({ mutationFn: () => api.delete<void>(url), onSettled: refresh }),
  };
}

/** Everything that is done; imports with missing songs stay. */
export function useArchiveDone() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>("/api/import/archive"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["jobs"] }),
  });
}

export function useClearArchive() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete<void>("/api/import/archive"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["jobs"] }),
  });
}
