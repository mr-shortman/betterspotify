/** Starting a radio, going on with it and keeping its songs. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import type { Radio, Track } from "../lib/types";
import { usePlayer } from "../player/store";
import { invalidateTrackCaches } from "../tracks/mutations";
import { useToast } from "../ui/Toast";

const messages = defineMessages({
  en: { kept: "“{title}” stays in your library" },
  de: { kept: "„{title}“ bleibt in deiner Bibliothek" },
});

/** The last radio of the user, whether it plays or not. */
export function useRadio(enabled = true) {
  return useQuery({ queryKey: ["radio"], queryFn: () => api.get<Radio | null>("/api/radio"), enabled });
}

/** Whether the queue is the one of this radio. */
export function useIsRadioPlaying(radio: Radio | null | undefined): boolean {
  return usePlayer(
    ({ role, context }) => role !== "party" && context.type === "radio" && context.id === radio?.seed_track_id,
  );
}

/**
 * Whether a radio can begin with the track. The title of a private file would have to go to YouTube, and a party plays no
 * private songs, which the ones of a radio are.
 */
export function useCanStartRadio(track: Track): boolean {
  const online = useConnection((state) => state.online);
  const party = usePlayer((state) => state.role === "party");
  return online && !party && track.status === "ready" && !(track.uploaded && track.private);
}

/** Plays the song at once and opens the page of the radio; the server adds the songs that follow. */
export function useStartRadio(): (track: Track) => void {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const start = useMutation({
    mutationFn: (track: Track) => api.post<Radio>("/api/radio", { track_id: track.id }),
    onSuccess: (radio) => queryClient.setQueryData(["radio"], radio),
    onError: (error) => toast(errorMessage(error, locale)),
  });
  return (track) => {
    // First: a browser only starts the sound inside the tap.
    usePlayer.getState().startRadio(track);
    start.mutate(track);
    void navigate("/radio");
  };
}

/** Takes a song of the radio into the library. */
export function useKeepTrack() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (track: Track) => api.post<Track>(`/api/tracks/${track.id}/keep`),
    onSuccess: (track) => {
      usePlayer.getState().updateKept(track.id);
      invalidateTrackCaches(queryClient, track.id);
      toast(t("kept", { title: track.title }));
    },
    onError: (error) => toast(errorMessage(error, locale)),
  });
}
