/** Songs of the library that sound like one song (`/tracks/:id/similar`). */
import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { useParams } from "react-router";
import { ArtistLink } from "../artists/ArtistLink";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { SimilarTracks, Track } from "../lib/types";
import { currentTrack, usePlayer } from "../player/store";
import { Button } from "../ui/Button";
import { DetailHeader } from "../ui/DetailHeader";
import { Spinner } from "../ui/Spinner";
import { Cover } from "./Cover";
import { TrackTable } from "./TrackTable";

const messages = defineMessages({
  en: {
    kind: "Sounds similar to",
    play: "Play",
    notAnalyzed: "This song has not been analyzed yet, so nothing can be compared with it. Try again later.",
    empty: "No other song has been analyzed yet.",
  },
  de: {
    kind: "Klingt ähnlich wie",
    play: "Abspielen",
    notAnalyzed: "Dieser Song wurde noch nicht analysiert, deshalb lässt sich nichts mit ihm vergleichen. Versuch es später noch einmal.",
    empty: "Es wurde noch kein anderer Song analysiert.",
  },
});

export function SimilarPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const id = Number(useParams<{ id: string }>().id);
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);
  const track = useQuery({ queryKey: ["track", id], queryFn: () => api.get<Track>(`/api/tracks/${id}`) });
  const similar = useQuery({
    queryKey: ["tracks", "similar", id],
    queryFn: () => api.get<SimilarTracks>(`/api/tracks/${id}/similar`),
  });
  const error = track.error ?? similar.error;
  const tracks = similar.data?.items ?? [];
  const play = (index: number) => playContext(tracks, index, { type: "tracks", id: null });

  return (
    <div className="page">
      {track.data && (
        <DetailHeader
          cover={
            <Cover youtubeId={track.data.youtube_id} hasCover={track.data.has_cover} size={600} className="h-full w-full" />
          }
          kind={t("kind")}
          title={track.data.title}
          actions={
            tracks.length > 0 && (
              <Button variant="primary" size="lg" onClick={() => play(0)}>
                <Play size={20} fill="currentColor" aria-hidden="true" />
                {t("play")}
              </Button>
            )
          }
        >
          <ArtistLink artist={track.data.artist} />
        </DetailHeader>
      )}
      {error !== null && <p className="text-sm text-danger">{errorMessage(error, locale)}</p>}
      {error === null && (track.isPending || similar.isPending) && <Spinner />}
      {similar.data && tracks.length === 0 && (
        <p className="max-w-2xl text-text-muted">{t(similar.data.analyzed ? "empty" : "notAnalyzed")}</p>
      )}
      {tracks.length > 0 && (
        <TrackTable
          tracks={tracks}
          onPlay={(_track, index) => play(index)}
          currentTrackId={currentTrackId}
          showAdded={false}
        />
      )}
    </div>
  );
}
