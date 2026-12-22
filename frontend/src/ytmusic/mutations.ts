/** Imports from YouTube Music and YouTube. Songs use the normal link import; new tracks reach the library
 * lists through the server events. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePrivateImport } from "../import/PrivateSwitch";
import { api } from "../lib/api";
import type { ImportRequest, JobDetail } from "../lib/types";

function useImport<T>(request: (input: T, isPrivate: boolean | undefined) => Promise<JobDetail>) {
  const isPrivate = usePrivateImport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: T) => request(input, isPrivate),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ytmusic"] });
      void queryClient.invalidateQueries({ queryKey: ["youtube"] });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

export function useImportSong() {
  return useImport((youtubeId: string, isPrivate) => {
    const url = `https://music.youtube.com/watch?v=${youtubeId}`;
    const body: ImportRequest = { url, mode: "video", private: isPrivate };
    return api.post<JobDetail>("/api/import", { ...body });
  });
}

export function useImportAlbum() {
  return useImport((browseId: string, isPrivate) =>
    api.post<JobDetail>(`/api/ytmusic/albums/${browseId}/import`, { private: isPrivate }),
  );
}

export function useImportArtist() {
  return useImport(({ channelId, albumIds }: { channelId: string; albumIds: string[] }, isPrivate) =>
    api.post<JobDetail>(`/api/ytmusic/artists/${channelId}/import`, { album_ids: albumIds, private: isPrivate }),
  );
}
