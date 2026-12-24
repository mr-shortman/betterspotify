/** Own music files that wait on the server for their import. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { Upload, UploadImportResult } from "../lib/types";
import type { TrackEditChanges } from "../tracks/mutations";

/** `url` of the import jobs made from own files. */
export const UPLOAD_JOB_URL = "upload:";

export function useUploads() {
  return useQuery({ queryKey: ["uploads"], queryFn: () => api.get<Upload[]>("/api/uploads") });
}

export function usePendingUpgrades() {
  return useQuery({
    queryKey: ["uploads", "pending"],
    queryFn: () => api.get<number>("/api/quality/pending"),
  });
}

export function useEditUpload() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, changes }: { id: number; changes: TrackEditChanges }) =>
      api.patch<Upload>(`/api/uploads/${id}`, changes),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["uploads"] }),
  });
}

/** Without an id all of them. */
export function useDeleteUpload() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number | null) => api.delete<void>(id === null ? "/api/uploads" : `/api/uploads/${id}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["uploads"] }),
  });
}

export function useImportUploads() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: { private: boolean | undefined; replace: number[]; keep: number[]; skip: number[] }) =>
      api.post<UploadImportResult>("/api/uploads/import", request),
    onSuccess: async () => {
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      await queryClient.invalidateQueries({ queryKey: ["uploads"] });
    },
  });
}
