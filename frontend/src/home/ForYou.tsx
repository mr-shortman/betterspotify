/** The second half of the home page: songs and albums of the library that fit what the user hears. */
import { AlbumCard } from "../albums/AlbumCard";
import { defineMessages, useT } from "../i18n";
import { useConnection } from "../lib/connection";
import type { HomeData, Track } from "../lib/types";
import { usePlayer } from "../player/store";
import { useStartRadio } from "../radio/actions";
import { RadioCover } from "../radio/RadioItems";
import { CoverButton } from "../ui/CoverCard";
import { Row, rowCardClass } from "../ui/Row";
import { TrackCard } from "./TrackCard";
import { TrackLine } from "./TrackLine";

const messages = defineMessages({
  en: {
    title: "For you",
    note: "From your library, new every day",
    similar: "Because you heard “{title}”",
    albums: "Albums for today",
    unheard: "Not heard yet",
    rediscover: "Haven't heard in a while",
    radio: "Start a radio",
    radioFrom: "Radio · {artist}",
  },
  de: {
    title: "Für dich",
    note: "Aus deiner Bibliothek, jeden Tag neu",
    similar: "Weil du „{title}“ gehört hast",
    albums: "Alben für heute",
    unheard: "Noch nicht gehört",
    rediscover: "Lange nicht gehört",
    radio: "Radio starten",
    radioFrom: "Radio · {artist}",
  },
});

const UNHEARD_LINES = 8;

interface ForYouProps {
  data: HomeData;
  onPlay: (tracks: Track[], index: number) => void;
}

function RadioStart({ track }: { track: Track }) {
  const t = useT(messages);
  const start = useStartRadio();
  return (
    <div className={rowCardClass}>
      <CoverButton
        onClick={() => start(track)}
        cover={<RadioCover radio={{ seed: track }} />}
        title={track.title}
        subtitle={t("radioFrom", { artist: track.artist.name })}
      />
    </div>
  );
}

export function ForYou({ data, onPlay }: ForYouProps) {
  const t = useT(messages);
  const online = useConnection((state) => state.online);
  const party = usePlayer((state) => state.role === "party");
  // A radio needs the server, and there is none in a party.
  const radioSongs = online && !party ? data.radio_songs : [];
  const [first, ...others] = data.similar;
  if ([data.similar, data.albums, data.unheard, data.rediscover, radioSongs].every((row) => row.length === 0)) return null;

  const cards = (tracks: Track[]) =>
    tracks.map((track, index) => <TrackCard key={track.id} track={track} onPlay={() => onPlay(tracks, index)} />);
  const similar = ({ seed, tracks }: HomeData["similar"][number]) => (
    <Row key={seed.id} sub title={t("similar", { title: seed.title })}>
      {cards(tracks)}
    </Row>
  );

  return (
    <section className="space-y-7 pt-4" aria-labelledby="for-you">
      <div>
        <h2 id="for-you" className="text-3xl! md:text-4xl!">
          {t("title")}
        </h2>
        <p className="mt-1 text-text-muted">{t("note")}</p>
      </div>
      {first && similar(first)}
      {data.albums.length > 0 && (
        <Row sub title={t("albums")}>
          {data.albums.map((album) => (
            <div key={album.id} className={rowCardClass}>
              <AlbumCard album={album} />
            </div>
          ))}
        </Row>
      )}
      {data.unheard.length > 0 && (
        <section>
          <h3 className="section mb-2">{t("unheard")}</h3>
          <ul className="grid grid-cols-1 gap-x-6 xl:grid-cols-2">
            {data.unheard.slice(0, UNHEARD_LINES).map((track, index) => (
              <TrackLine key={track.id} track={track} onPlay={() => onPlay(data.unheard, index)} />
            ))}
          </ul>
        </section>
      )}
      {others.map(similar)}
      {radioSongs.length > 0 && (
        <Row sub title={t("radio")}>
          {radioSongs.map((track) => (
            <RadioStart key={track.id} track={track} />
          ))}
        </Row>
      )}
      {data.rediscover.length > 0 && (
        <Row sub title={t("rediscover")}>
          {cards(data.rediscover)}
        </Row>
      )}
    </section>
  );
}
