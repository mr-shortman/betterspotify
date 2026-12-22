/** Upload of an exported Spotify playlist; the review page opens when the server has read it (SPEC §3.6). */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api } from "../lib/api";
import type { SpotifyImport } from "../lib/types";

export function useSpotifyCsv() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return api.post<SpotifyImport>("/api/spotify-imports/csv", form);
    },
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["spotify-imports"] });
      navigate(`/import/spotify/${created.id}`);
    },
  });
}
