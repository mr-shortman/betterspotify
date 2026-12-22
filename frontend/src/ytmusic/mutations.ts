/** Imports from YouTube Music and YouTube. Songs use the normal link import; new tracks reach the library
 * lists through the server events. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { ImportRequest, JobDetail } from "../lib/types";

function useImport<T>(request: (input: T) => Promise<JobDetail>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ytmusic"] });
      void queryClient.invalidateQueries({ queryKey: ["youtube"] });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

export function useImportSong() {
  return useImport((youtubeId: string) => {
    const body: ImportRequest = { url: `https://music.youtube.com/watch?v=${youtubeId}`, mode: "video" };
    return api.post<JobDetail>("/api/import", { ...body });
  });
}

export function useImportAlbum() {
  return useImport((browseId: string) => api.post<JobDetail>(`/api/ytmusic/albums/${browseId}/import`));
}

export function useImportArtist() {
  return useImport(({ channelId, albumIds }: { channelId: string; albumIds: string[] }) =>
    api.post<JobDetail>(`/api/ytmusic/artists/${channelId}/import`, { album_ids: albumIds }),
  );
}
