/** Changes of a whole playlist that its page and its context menu share. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { Playlist } from "../lib/types";
import { useSubmitChange } from "../offline/sendChanges";

export function useFollowPlaylist() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, followed }: Pick<Playlist, "id" | "followed">) =>
      followed ? api.delete<void>(`/api/playlists/${id}/follow`) : api.put<void>(`/api/playlists/${id}/follow`),
    onSuccess: (_, { id }) => {
      void queryClient.invalidateQueries({ queryKey: ["playlist", id] });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
    },
  });
}

export function useDeletePlaylist() {
  const queryClient = useQueryClient();
  const submit = useSubmitChange();
  return useMutation({
    mutationFn: (id: number) => submit({ type: "delete", playlist_id: id }),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: ["playlist", id] });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
    },
  });
}
