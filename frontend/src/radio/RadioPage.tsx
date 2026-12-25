/** A radio (`/radio/:id`, without an id the last one): the song it began with, what plays, what is still loading, and what the user wants to keep. */
import { useState } from "react";
import { BookmarkPlus, Check, Eye, EyeOff, ListMusic, Pause, Play, Plus, Radio as RadioIcon } from "lucide-react";
import { useParams } from "react-router";
import { ArtistLink } from "../artists/ArtistLink";
import { useMe } from "../auth/useMe";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { useConnection } from "../lib/connection";
import type { Radio, RadioEntry, RadioMood, Track } from "../lib/types";
import { currentTrack, usePlayer } from "../player/store";
import { Cover } from "../tracks/Cover";
import { coverId } from "../tracks/coverId";
import { TrackMenu } from "../tracks/TrackMenu";
import { Button } from "../ui/Button";
import { Chips } from "../ui/Chips";
import { DetailHeader } from "../ui/DetailHeader";
import { Spinner } from "../ui/Spinner";
import { Thumbnail } from "../ytmusic/Thumbnail";
import {
  playRadioTrack,
  resumeRadio,
  useExtendRadio,
  useHideRadio,
  useIsRadioPlaying,
  useKeepRadio,
  useKeepTrack,
  useRadio,
  useRadioMood,
} from "./actions";
import { RadioPlaylistDialog } from "./RadioPlaylistDialog";

const messages = defineMessages({
  en: {
    kind: "Radio",
    play: "Play",
    pause: "Pause",
    playTrack: "Play {title}",
    none: "No radio yet. Choose “Go to radio” in the menu of a song.",
    starting: "Looking for songs that fit…",
    note: "New songs disappear after two days unless you keep them.",
    new: "New",
    keep: "Keep",
    kept: "Kept",
    skipped: "Skipped",
    keepAll: "Keep all",
    makePlaylist: "Make a playlist",
    more: "More songs",
    mood: "Mood",
    same: "Like the song",
    sadder: "Sadder",
    happier: "Happier",
    calmer: "Calmer",
    harder: "Harder",
    hide: "Hide from playlists",
    show: "Show in playlists",
    youtube_blocked: "YouTube is limiting the server right now. Until that is over, the radio plays songs of the library.",
    youtube_unavailable: "YouTube Music does not answer right now. Until it does, the radio plays songs of the library.",
    no_match: "YouTube Music does not have this song, so it knows nothing that fits.",
    no_songs: "There is nothing new that fits right now.",
  },
  de: {
    kind: "Radio",
    play: "Abspielen",
    pause: "Pause",
    playTrack: "{title} abspielen",
    none: "Noch kein Radio. Wähle „Zum Radio“ im Menü eines Songs.",
    starting: "Suche passende Songs …",
    note: "Neue Songs verschwinden nach zwei Tagen, wenn du sie nicht behältst.",
    new: "Neu",
    keep: "Behalten",
    kept: "Behalten",
    skipped: "Übersprungen",
    keepAll: "Alle behalten",
    makePlaylist: "Zur Playlist machen",
    more: "Mehr Songs",
    mood: "Stimmung",
    same: "Wie der Song",
    sadder: "Trauriger",
    happier: "Fröhlicher",
    calmer: "Ruhiger",
    harder: "Härter",
    hide: "Bei Playlists ausblenden",
    show: "Bei Playlists anzeigen",
    youtube_blocked: "YouTube bremst den Server gerade aus. Solange spielt das Radio Songs aus der Bibliothek.",
    youtube_unavailable: "YouTube Music antwortet gerade nicht. Solange spielt das Radio Songs aus der Bibliothek.",
    no_match: "Diesen Song hat YouTube Music nicht, deshalb kennt es auch nichts, was dazu passt.",
    no_songs: "Gerade gibt es nichts Neues, was passt.",
  },
});

const MOODS: RadioMood[] = ["same", "sadder", "happier", "calmer", "harder"];

export function RadioPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const { id } = useParams<{ id?: string }>();
  const query = useRadio(id === undefined ? null : Number(id));
  return (
    <div className="page">
      {query.isPending && <Spinner />}
      {query.isError && !query.data && <p className="text-sm text-danger">{errorMessage(query.error, locale)}</p>}
      {query.data === null && <p className="max-w-2xl text-text-muted">{t("none")}</p>}
      {query.data && <RadioView radio={query.data} />}
    </div>
  );
}

function RadioView({ radio }: { radio: Radio }) {
  const t = useT(messages);
  const { seed } = radio;
  const listed = useMe().data?.show_radios === true;
  const online = useConnection((state) => state.online);
  const hide = useHideRadio();
  const keep = useKeepRadio();
  const [makesPlaylist, setMakesPlaylist] = useState(false);
  const active = useIsRadioPlaying(radio);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const party = usePlayer((state) => state.role === "party");
  const canPlay = !party && (seed !== null || radio.entries.some(({ track }) => track !== null));
  const entries = seed ? [firstEntry(seed), ...radio.entries] : radio.entries;
  const play = (track: Track) => playRadioTrack(radio, track);

  function toggle() {
    if (active) usePlayer.getState().toggle();
    else resumeRadio(radio);
  }

  const playing = active && isPlaying;
  return (
    <>
      <DetailHeader
        cover={
          seed ? (
            <Cover id={coverId(seed)} size={600} className="h-full w-full" />
          ) : (
            <span className="flex h-full w-full items-center justify-center bg-surface-raised">
              <RadioIcon size={64} aria-hidden="true" />
            </span>
          )
        }
        kind={t("kind")}
        title={radio.title}
        actions={
          <>
            {canPlay && (
              <Button variant="primary" size="lg" onClick={toggle}>
                {playing ? (
                  <Pause size={20} fill="currentColor" aria-hidden="true" />
                ) : (
                  <Play size={20} fill="currentColor" aria-hidden="true" />
                )}
                {t(playing ? "pause" : "play")}
              </Button>
            )}
            {radio.unkept > 0 && (
              <Button disabled={!online || keep.isPending} onClick={() => keep.mutate(radio)}>
                <BookmarkPlus size={18} aria-hidden="true" />
                {t("keepAll")}
              </Button>
            )}
            {radio.entries.length > 0 && (
              <Button disabled={!online} onClick={() => setMakesPlaylist(true)}>
                <ListMusic size={18} aria-hidden="true" />
                {t("makePlaylist")}
              </Button>
            )}
            {listed && (
              <Button
                disabled={!online || hide.isPending}
                onClick={() => hide.mutate({ id: radio.seed_track_id, hidden: !radio.hidden })}
              >
                {radio.hidden ? <Eye size={18} aria-hidden="true" /> : <EyeOff size={18} aria-hidden="true" />}
                {t(radio.hidden ? "show" : "hide")}
              </Button>
            )}
          </>
        }
      >
        <p>{seed ? <ArtistLink artist={seed.artist} /> : radio.artist}</p>
        <p className="text-sm">{t("note")}</p>
      </DetailHeader>
      {radio.has_moods && <Moods radio={radio} />}
      {radio.notice !== null && (
        <p className="max-w-2xl rounded-2xl bg-surface-raised px-4 py-3 text-sm" role="status">
          {t(radio.notice)}
        </p>
      )}
      {radio.renewing && !radio.starting && <Looking />}
      {entries.length > 0 && (
        <ul>
          {entries.map((entry) => (
            <EntryRow key={entry.youtube_id} entry={entry} active={active} onPlay={party ? undefined : play} />
          ))}
        </ul>
      )}
      {radio.starting && <Looking />}
      {!radio.starting && <MoreSongs radio={radio} />}
      {makesPlaylist && <RadioPlaylistDialog radio={radio} onClose={() => setMakesPlaylist(false)} />}
    </>
  );
}

function Looking() {
  const t = useT(messages);
  return (
    <p className="flex items-center gap-3 text-text-muted" role="status">
      <Spinner />
      {t("starting")}
    </p>
  );
}

/** What the songs sound like, compared with the first one. */
function Moods({ radio }: { radio: Radio }) {
  const t = useT(messages);
  const online = useConnection((state) => state.online);
  const choose = useRadioMood(radio.seed_track_id);
  // At once, without waiting for the server.
  const mood = choose.isPending ? choose.variables : radio.mood;
  return (
    <Chips
      label={t("mood")}
      value={mood}
      options={MOODS.map((value) => ({ value, label: t(value) }))}
      onChange={(value) => choose.mutate(value)}
      disabled={!online}
    />
  );
}

/** Makes the radio longer, as often as the user likes. */
function MoreSongs({ radio }: { radio: Radio }) {
  const t = useT(messages);
  const online = useConnection((state) => state.online);
  const extend = useExtendRadio();
  const [songsBefore, setSongsBefore] = useState<number | null>(null);
  const looking = radio.extending || extend.isPending;
  // The notice at the top may be far away from the button.
  const foundNothing = !looking && radio.notice !== null && songsBefore === radio.entries.length;

  return (
    <div className="flex flex-col items-center gap-3">
      <Button
        disabled={!online || looking}
        onClick={() => {
          setSongsBefore(radio.entries.length);
          extend.mutate(radio);
        }}
      >
        {looking ? <Spinner className="size-4" /> : <Plus size={18} aria-hidden="true" />}
        {t("more")}
      </Button>
      {foundNothing && radio.notice && (
        <p className="max-w-2xl text-center text-sm text-text-muted" role="status">
          {t(radio.notice)}
        </p>
      )}
    </div>
  );
}

/** The song the radio began with, as the first one of the list. */
function firstEntry(track: Track): RadioEntry {
  return {
    youtube_id: track.youtube_id,
    title: track.title,
    artists: [track.artist.name],
    duration_s: track.duration_s,
    thumbnail_url: null,
    state: "ready",
    // It can come from another radio, and can be kept as well then.
    new: track.temporary === true,
    result: null,
    track,
  };
}

interface EntryRowProps {
  entry: RadioEntry;
  active: boolean;
  onPlay?: (track: Track) => void;
}

function EntryRow({ entry, active, onPlay }: EntryRowProps) {
  const t = useT(messages);
  const { track } = entry;
  const isCurrent = usePlayer((state) => active && track !== null && currentTrack(state)?.id === track.id);
  const title = track?.title ?? entry.title;
  const isNew = entry.new && (track === null || track.temporary === true);
  return (
    <li
      className={`group flex items-center gap-3 rounded-2xl py-1 pr-1 pl-2 ${track ? "hover:bg-surface-raised" : ""}`}
      aria-current={isCurrent || undefined}
    >
      <div className={`relative flex min-w-0 flex-1 items-center gap-3 ${track ? "" : "opacity-55"}`}>
        {track ? (
          <Cover id={coverId(track)} size={120} className="size-11.5 shrink-0" />
        ) : (
          <Thumbnail url={entry.thumbnail_url} className="size-11.5 shrink-0" />
        )}
        <div className="min-w-0 flex-1">
          {track && onPlay ? (
            <button
              type="button"
              aria-label={t("playTrack", { title })}
              className={`stretched block w-full truncate text-left font-semibold ${isCurrent ? "text-accent" : ""}`}
              onClick={() => onPlay(track)}
            >
              {title}
            </button>
          ) : (
            <div className="truncate font-semibold">{title}</div>
          )}
          <div className="flex items-center gap-1.5 text-sm text-text-muted">
            {isNew && (
              <span className="shrink-0 rounded-full bg-surface-hover px-2 text-xs font-medium text-text">{t("new")}</span>
            )}
            {entry.result === "skipped" && <span className="shrink-0">{t("skipped")} ·</span>}
            <span className="min-w-0 truncate">
              {track ? <ArtistLink artist={track.artist} /> : entry.artists.join(", ")}
            </span>
          </div>
        </div>
      </div>
      {entry.state === "loading" && <Spinner className="mx-3 size-4" />}
      {track && entry.new && <KeepButton track={track} />}
      {track && <TrackMenu track={track} />}
    </li>
  );
}

function KeepButton({ track }: { track: Track }) {
  const t = useT(messages);
  const online = useConnection((state) => state.online);
  const keep = useKeepTrack();
  if (track.temporary !== true) {
    return (
      <span className="flex min-h-9 shrink-0 items-center gap-2 px-3.5 text-sm text-text-muted">
        <Check size={16} aria-hidden="true" />
        <span className="max-md:sr-only">{t("kept")}</span>
      </span>
    );
  }
  return (
    <Button
      size="sm"
      className="max-md:px-3 pointer-coarse:min-h-11"
      title={t("keep")}
      disabled={!online || keep.isPending}
      onClick={() => keep.mutate(track)}
    >
      <BookmarkPlus size={16} aria-hidden="true" />
      <span className="max-md:sr-only">{t("keep")}</span>
    </Button>
  );
}
