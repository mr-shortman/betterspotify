/** Search for songs by a description: "sad piano for a rainy evening". Only the own library, only on the server. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { useMe } from "../auth/useMe";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { SoundSearchResult } from "../lib/types";
import { useDebounced } from "../lib/useDebounced";
import { currentTrack, usePlayer } from "../player/store";
import { TrackTable } from "../tracks/TrackTable";
import { Spinner } from "../ui/Spinner";
import { SearchBy } from "./SearchBy";
import { searchPath } from "./SearchField";

const messages = defineMessages({
  en: {
    intro: "Describe what you want to hear: a mood, a place, instruments, a genre. The songs of your library that fit best come first.",
    examples: "For example",
    example1: "Driving alone at night in the rain",
    example2: "Angry street rap with a hard bass",
    example3: "Calm acoustic guitar at a campfire",
    example4: "Fast techno for a party",
    results: "Sounds like this",
    not_analyzed: "No song has been analyzed yet, so there is nothing to compare your description with.",
    not_ready: "The songs are being analyzed. The search by sound starts as soon as the analyzer has brought the part that understands texts.",
    off: "The search by sound is switched off on this server.",
    addAnalyzer: "Add an analyzer in the admin area.",
    askAdmin: "An admin can add an analyzer that listens to the songs.",
    empty: "There are no songs in your library that were analyzed.",
  },
  de: {
    intro: "Beschreibe, was du hören willst: eine Stimmung, einen Ort, Instrumente, ein Genre. Die Songs deiner Bibliothek, die am besten passen, stehen oben.",
    examples: "Zum Beispiel",
    example1: "Nachts allein im Regen Auto fahren",
    example2: "Wütender Straßenrap mit hartem Bass",
    example3: "Ruhige Akustikgitarre am Lagerfeuer",
    example4: "Schneller Techno für eine Party",
    results: "Klingt danach",
    not_analyzed: "Es wurde noch kein Song analysiert. Deshalb gibt es nichts, womit deine Beschreibung verglichen werden kann.",
    not_ready: "Die Songs werden gerade analysiert. Die Klangsuche geht, sobald der Analyzer den Teil gebracht hat, der Texte versteht.",
    off: "Die Klangsuche ist auf diesem Server ausgeschaltet.",
    addAnalyzer: "Füge in der Verwaltung einen Analyzer hinzu.",
    askAdmin: "Ein Admin kann einen Analyzer hinzufügen, der die Songs anhört.",
    empty: "In deiner Bibliothek gibt es keine analysierten Songs.",
  },
});

/** Every search computes on the server, so it starts when the sentence is probably finished. */
const SETTLE_MS = 600;
const MIN_LENGTH = 3;
const MAX_LENGTH = 300;
const EXAMPLES = ["example1", "example2", "example3", "example4"] as const;

export function SoundSearch({ query }: { query: string }) {
  const settled = useDebounced(query, SETTLE_MS).slice(0, MAX_LENGTH);
  return (
    <div className="page">
      <SearchBy query={query} bySound />
      {query.length < MIN_LENGTH ? <SoundStart /> : <SoundResults text={settled} />}
    </div>
  );
}

function SoundStart() {
  const t = useT(messages);
  const navigate = useNavigate();
  return (
    <>
      <p className="max-w-2xl text-text-muted">{t("intro")}</p>
      <section>
        <h2 className="mb-3">{t("examples")}</h2>
        <div className="flex flex-wrap gap-2">
          {EXAMPLES.map((key) => (
            <button
              key={key}
              type="button"
              className="chip max-w-full"
              onClick={() => navigate(searchPath(t(key), true), { replace: true })}
            >
              <span className="truncate">{t(key)}</span>
            </button>
          ))}
        </div>
      </section>
    </>
  );
}

function SoundResults({ text }: { text: string }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const isAdmin = useMe().data?.role === "admin";
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);
  const search = useQuery({
    queryKey: ["search", "sound", text],
    queryFn: () => api.get<SoundSearchResult>(`/api/search/sound?limit=50&q=${encodeURIComponent(text)}`),
    enabled: text.length >= MIN_LENGTH,
    placeholderData: keepPreviousData,
  });
  const result = search.data;
  const tracks = result?.tracks ?? [];

  return (
    <section className="space-y-5" aria-label={t("results")}>
      <h2>{t("results")}</h2>
      {(search.isPending || search.isPlaceholderData) && <Spinner />}
      {search.isError && <p className="text-sm text-danger">{errorMessage(search.error, locale)}</p>}
      {result && result.status !== "ready" && (
        <p className="max-w-2xl text-text-muted">
          {t(result.status)}
          {result.status === "not_analyzed" && ` ${t(isAdmin ? "addAnalyzer" : "askAdmin")}`}
        </p>
      )}
      {result?.status === "ready" && tracks.length === 0 && <p className="text-text-muted">{t("empty")}</p>}
      {tracks.length > 0 && (
        <TrackTable
          tracks={tracks}
          onPlay={(_track, index) => playContext(tracks, index, { type: "search", id: null })}
          currentTrackId={currentTrackId}
          showAdded={false}
        />
      )}
    </section>
  );
}
