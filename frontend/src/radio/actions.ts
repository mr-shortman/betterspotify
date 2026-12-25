/** Starting a radio, going on with it, making it longer, hiding it and keeping its songs. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import { useMe } from "../auth/useMe";
import type { Playlist, Radio, RadioMood, RadioRef, Track } from "../lib/types";
import { usePlayer } from "../player/store";
import { invalidateTrackCaches } from "../tracks/mutations";
import { useToast } from "../ui/Toast";

const messages = defineMessages({
  en: {
    kept: "“{title}” stays in your library",
    keptAll: "All songs stay in your library",
    keptAllLoading: "All songs stay in your library. {count} still have to be downloaded.",
  },
  de: {
    kept: "„{title}“ bleibt in deiner Bibliothek",
    keptAll: "Alle Songs bleiben in deiner Bibliothek",
    keptAllLoading: "Alle Songs bleiben in deiner Bibliothek. {count} werden noch heruntergeladen.",
  },
});

/** The radio that began with a track; without an id the one that plays, or else the last one started. */
export function useRadio(id: number | null, enabled = true) {
  return useQuery({
    queryKey: ["radio", id ?? "last"],
    queryFn: () => api.get<Radio | null>(id === null ? "/api/radio" : `/api/radios/${id}`),
    enabled,
  });
}

/** The radios that stand among the playlists. They need the server, so there are none without a connection. */
export function useListedRadios(): RadioRef[] {
  const wanted = useMe().data?.show_radios === true;
  const online = useConnection((state) => state.online);
  const radios = useQuery({
    queryKey: ["radio", "list"],
    queryFn: () => api.get<RadioRef[]>("/api/radios"),
    enabled: wanted && online,
  });
  return wanted && online ? (radios.data ?? []) : [];
}

/** Hides a radio from the playlists or shows it there again; whether it plays does not matter. */
export function useHideRadio() {
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, hidden }: { id: number; hidden: boolean }) => api.patch<Radio>(`/api/radios/${id}`, { hidden }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["radio"] });
      // It also leaves what was heard last.
      void queryClient.invalidateQueries({ queryKey: ["home"] });
    },
    onError: (error) => toast(errorMessage(error, locale)),
  });
}

/** Other songs take the place of those that wait. The server tells when they are there. */
export function useRadioMood(id: number) {
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (mood: RadioMood) => api.patch<Radio>(`/api/radios/${id}`, { mood }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["radio"] }),
    onError: (error) => toast(errorMessage(error, locale)),
  });
}

/**
 * Plays a song of the radio. The queue always begins with the song of the radio, followed by what the server already
 * handed over; the server adds the rest.
 */
export function playRadioTrack(radio: Radio, track: Track): void {
  const { queue, context, playFromQueue, playContext } = usePlayer.getState();
  const active = context.type === "radio" && context.id === radio.seed_track_id;
  const position = active ? queue.findIndex(({ id }) => id === track.id) : -1;
  if (position >= 0) {
    playFromQueue(position);
    return;
  }
  const tracks = playable(radio, track);
  playContext(tracks, tracks.indexOf(track), { type: "radio", id: radio.seed_track_id });
}

/** Goes on after what was heard already, or begins with the song of the radio. */
export function resumeRadio(radio: Radio): void {
  const left = radio.entries.filter(({ track, result }) => track !== null && result === null);
  const next = (left.find(({ state }) => state === "ready") ?? left[0])?.track;
  const begun = radio.entries.some(({ result }) => result !== null);
  if (begun && next) {
    playRadioTrack(radio, next);
    return;
  }
  const tracks = playable(radio);
  // All of them were heard: only the first song, so that new ones follow it.
  usePlayer.getState().playContext(begun ? tracks.slice(0, 1) : tracks, 0, { type: "radio", id: radio.seed_track_id });
}

function playable({ seed, entries }: Radio, also?: Track): Track[] {
  const handedOver = entries.flatMap(({ state, track }) =>
    track !== null && (state === "ready" || track === also) ? [track] : [],
  );
  return seed ? [seed, ...handedOver] : handedOver;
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
    onSuccess: (radio) => {
      queryClient.setQueryData(["radio", radio.seed_track_id], radio);
      void queryClient.invalidateQueries({ queryKey: ["radio", "list"] });
    },
    onError: (error, track) => {
      void queryClient.resetQueries({ queryKey: ["radio", track.id] });
      toast(errorMessage(error, locale));
    },
  });
  return (track) => {
    // First: a browser only starts the sound inside the tap.
    usePlayer.getState().startRadio(track);
    // The page does not wait for the server, which does not know the radio yet.
    queryClient.setQueryData<Radio>(["radio", track.id], {
      seed_track_id: track.id,
      title: track.title,
      artist: track.artist.name,
      starting: true,
      extending: false,
      renewing: false,
      mood: "same",
      has_moods: false,
      unkept: 0,
      notice: null,
      hidden: false,
      seed: track,
      entries: [],
    });
    start.mutate(track);
    void navigate(`/radio/${track.id}`);
  };
}

/** Asks for as many songs again as a radio begins with. The server tells when they are there. */
export function useExtendRadio() {
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (radio: Radio) => api.post<Radio>(`/api/radios/${radio.seed_track_id}/extend`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["radio"] }),
    onError: (error) => toast(errorMessage(error, locale)),
  });
}

/** The player shows as well that the songs stay. */
function markKept({ seed, entries }: Radio): void {
  const { updateKept } = usePlayer.getState();
  for (const track of [seed, ...entries.map((entry) => entry.track)]) if (track) updateKept(track.id);
}

/** Takes all songs of a radio into the library; the server downloads those that are not there yet. */
export function useKeepRadio() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (radio: Radio) => api.post<Radio>(`/api/radios/${radio.seed_track_id}/keep`),
    onSuccess: (radio) => {
      markKept(radio);
      invalidateTrackCaches(queryClient);
      const count = radio.entries.filter(({ state }) => state === "loading").length;
      toast(count > 0 ? t("keptAllLoading", { count }) : t("keptAll"));
    },
    onError: (error) => toast(errorMessage(error, locale)),
  });
}

/** A new playlist with all songs of a radio, which keeps them. */
export function useRadioPlaylist() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ radio, name }: { radio: Radio; name: string }) =>
      api.post<Playlist>(`/api/radios/${radio.seed_track_id}/playlist`, { name }),
    onSuccess: (_, { radio }) => {
      markKept(radio);
      invalidateTrackCaches(queryClient);
    },
  });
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
