/** TanStack mutations for track actions. Invalidations follow the query keys of AGENTS.md. */
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { CutTimes, Track, TrackAnalysis } from "../lib/types";
import { useMakePlaylist, useSubmitChange } from "../offline/sendChanges";
import { usePlayer } from "../player/store";

export type TrackEditChanges = {
  title?: string;
  artist?: string;
  album?: string | null;
  year?: number | null;
};

/** Caches that embed track data: lists, detail, likes, playlist entries, album/artist tracks, search, home. */
export function invalidateTrackCaches(queryClient: QueryClient, trackId?: number): void {
  const keys = [
    ["tracks"],
    trackId === undefined ? ["track"] : ["track", trackId],
    ["likes"],
    ["playlist"],
    ["album"],
    ["artist"],
    ["search"],
    ["home"],
    ["radio"],
  ];
  for (const queryKey of keys) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

export function useLikeTrack() {
  const queryClient = useQueryClient();
  const submit = useSubmitChange();
  return useMutation({
    mutationFn: (track: Track) => submit({ type: "like", track: { ...track, liked: !track.liked }, liked: !track.liked }),
    onSuccess: (_data, track) => {
      usePlayer.getState().updateLiked(track.id, !track.liked);
      if (!track.liked) usePlayer.getState().acceptSuggestion(track.id, { type: "liked", id: null });
      invalidateTrackCaches(queryClient, track.id);
    },
  });
}

export function useDeleteTrack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (trackId: number) => api.delete<void>(`/api/tracks/${trackId}`),
    onSuccess: (_data, trackId) => invalidateTrackCaches(queryClient, trackId),
  });
}

export function useEditTrack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ trackId, changes }: { trackId: number; changes: TrackEditChanges }) =>
      api.patch<Track>(`/api/tracks/${trackId}`, changes),
    onSuccess: (_data, { trackId }) => invalidateTrackCaches(queryClient, trackId),
  });
}

export function useCutTrack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ trackId, cut }: { trackId: number; cut: CutTimes }) =>
      api.put<Track>(`/api/tracks/${trackId}/cut`, { ...cut }),
    onSuccess: (_data, { trackId }) => invalidateTrackCaches(queryClient, trackId),
  });
}

/** Null takes the own text back. */
export function useDescribeTrack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ trackId, description }: { trackId: number; description: string | null }) =>
      api.put<TrackAnalysis>(`/api/tracks/${trackId}/analysis`, { description }),
    onSuccess: (_data, { trackId }) => {
      void queryClient.invalidateQueries({ queryKey: ["track", trackId] });
      // Songs that sound similar.
      void queryClient.invalidateQueries({ queryKey: ["tracks"] });
    },
  });
}

/** A cover on the server, one of YouTube Music, a picture of the user, or none. */
export type CoverPick = { cover_id: string } | { url: string } | { file: File } | { cover_id: null };

export function useChangeCover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ trackId, pick, wholeAlbum }: { trackId: number; pick: CoverPick; wholeAlbum: boolean }) => {
      const path = `/api/tracks/${trackId}/cover`;
      if (!("file" in pick)) return api.put<Track>(path, { ...pick, whole_album: wholeAlbum });
      const form = new FormData();
      form.append("file", pick.file);
      return api.post<Track>(`${path}?whole_album=${wholeAlbum}`, form);
    },
    onSuccess: (track) => {
      usePlayer.getState().updateSource(track.id, track.youtube_id, track);
      invalidateTrackCaches(queryClient, track.id);
      for (const name of ["albums", "playlists"]) void queryClient.invalidateQueries({ queryKey: [name] });
    },
  });
}

/** Share a private track or make a shared one private. */
export function useSetPrivate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ trackId, value }: { trackId: number; value: boolean }) =>
      api.put<Track>(`/api/tracks/${trackId}/visibility`, { private: value }),
    onSuccess: (_data, { trackId }) => {
      invalidateTrackCaches(queryClient, trackId);
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
    },
  });
}

export function useReplaceSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ trackId, url }: { trackId: number; url: string }) =>
      api.post<Track>(`/api/tracks/${trackId}/source`, { url }),
    onSuccess: (_data, { trackId }) => {
      invalidateTrackCaches(queryClient, trackId);
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

/** Puts a track into a playlist or takes it out. */
export function useSetInPlaylist() {
  const queryClient = useQueryClient();
  const submit = useSubmitChange();
  return useMutation({
    mutationFn: ({ playlistId, track, wanted }: { playlistId: number; track: Track; wanted: boolean }) =>
      submit(
        wanted
          ? { type: "add", playlist_id: playlistId, track }
          : { type: "remove", playlist_id: playlistId, track_id: track.id },
      ),
    onSuccess: (_data, { playlistId, track, wanted }) => {
      if (wanted) {
        usePlayer.getState().updateKept(track.id);
        usePlayer.getState().acceptSuggestion(track.id, { type: "playlist", id: playlistId });
      }
      void queryClient.invalidateQueries({ queryKey: ["playlist", playlistId] });
    },
  });
}

export function useCreatePlaylist() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: useMakePlaylist(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
    },
  });
}
