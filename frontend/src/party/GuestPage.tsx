/**
 * The page behind the link of a public party. People without an account join, with or without a name, see what plays
 * and add songs of the shared library. Users of this server join with their account instead.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Music, Plus, Search, X } from "lucide-react";
import { useNavigate, useParams } from "react-router";
import { AuthLayout } from "../auth/AuthLayout";
import { useNoOfflineMode } from "../offline/mode";
import { useMe } from "../auth/useMe";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api, ApiError } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { GuestEntry, GuestTrack, GuestView } from "../lib/types";
import { useDebounced } from "../lib/useDebounced";
import { Button, IconButton } from "../ui/Button";
import { Logo } from "../ui/Logo";
import { Spinner } from "../ui/Spinner";
import { StatusBarInset } from "../ui/StatusBarInset";
import { ToastViewport, useToast } from "../ui/Toast";

const messages = defineMessages({
  en: {
    title: "Party of {name}",
    subtitle: "Add songs to the queue. No account needed.",
    name: "Your name (optional)",
    join: "Join",
    anonymous: "Join anonymously",
    asUser: "Join as {name}",
    asGuest: "or as a guest",
    over: "This party is over, or the link is no longer valid.",
    playing: "Now playing",
    paused: "Paused",
    nothing: "Nothing is playing yet. Add the first song!",
    search: "Search for songs",
    clear: "Clear search",
    noResults: "Nothing found in the library of this party.",
    upcoming: "Next up",
    empty: "The queue is empty.",
    add: "Add {title}",
    added: "“{title}” is in the queue",
    isAdded: "In the queue",
    remove: "Remove {title}",
    left: "You can add {count} more songs",
    leftOne: "You can add one more song",
    leftNone: "You have 5 songs waiting. More are possible when one has played.",
    mine: "added by you",
    by: "added by {name}",
    guest: "a guest",
    leave: "Leave",
  },
  de: {
    title: "Party von {name}",
    subtitle: "Füge Songs zur Warteschlange hinzu. Ein Konto brauchst du nicht.",
    name: "Dein Name (optional)",
    join: "Beitreten",
    anonymous: "Anonym beitreten",
    asUser: "Als {name} beitreten",
    asGuest: "oder als Gast",
    over: "Diese Party ist vorbei, oder der Link gilt nicht mehr.",
    playing: "Läuft gerade",
    paused: "Pausiert",
    nothing: "Es läuft noch nichts. Füge den ersten Song hinzu!",
    search: "Songs suchen",
    clear: "Suche leeren",
    noResults: "In der Bibliothek dieser Party wurde nichts gefunden.",
    upcoming: "Als Nächstes",
    empty: "Die Warteschlange ist leer.",
    add: "{title} hinzufügen",
    added: "„{title}“ ist in der Warteschlange",
    isAdded: "In der Warteschlange",
    remove: "{title} entfernen",
    left: "Du kannst noch {count} Songs hinzufügen",
    leftOne: "Du kannst noch einen Song hinzufügen",
    leftNone: "5 Songs von dir warten. Weitere gehen, wenn einer davon gelaufen ist.",
    mine: "von dir",
    by: "von {name}",
    guest: "einem Gast",
    leave: "Verlassen",
  },
});

/** Guests have no event stream: many of them come and go, and nothing here has to be exact. */
const REFRESH_MS = 4000;
const VIEW_KEY = ["party-guest"];

export function GuestPage() {
  useNoOfflineMode();
  const { link = "" } = useParams();
  const info = useQuery({
    queryKey: ["party-guest", "link", link],
    queryFn: () =>
      api.get<{ party_id: string; host_name: string }>(`/api/party-guest/link?link=${encodeURIComponent(link)}`),
    retry: false,
  });
  const view = useQuery({
    queryKey: VIEW_KEY,
    queryFn: async () => {
      try {
        return await api.get<GuestView>("/api/party-guest");
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    refetchInterval: (query) => (query.state.data ? REFRESH_MS : false),
  });
  const locale = useLocale((state) => state.locale);
  const t = useT(messages);
  const isGuest = Boolean(view.data);
  const wasGuest = useRef(false);
  const { refetch: checkLink } = info;

  // No guest any more: the host has ended the party, or only this guest has left it.
  useEffect(() => {
    if (wasGuest.current && !isGuest) void checkLink();
    wasGuest.current = isGuest;
  }, [isGuest, checkLink]);

  // A guest who is there stays, also when the host has made a new link meanwhile.
  if (view.data && (info.data === undefined || info.data.party_id === view.data.party_id)) {
    return <GuestParty view={view.data} />;
  }
  if (info.isPending || view.isPending) {
    return (
      <div className="flex h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (info.isError) {
    const gone = info.error instanceof ApiError && info.error.code === "party_not_found";
    return (
      <AuthLayout title={gone ? t("over") : errorMessage(info.error, locale)}>
        {!gone && (
          <Button className="mt-6" onClick={() => void info.refetch()}>
            ↻
          </Button>
        )}
      </AuthLayout>
    );
  }
  return <JoinForm link={link} host={info.data.host_name} />;
}

function JoinForm({ link, host }: { link: string; host: string }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useMe();
  const [name, setName] = useState("");
  const join = useMutation({
    mutationFn: (body: { link: string; name: string | null }) => api.post<GuestView>("/api/party-guest/join", body),
    onSuccess: (view) => queryClient.setQueryData(VIEW_KEY, view),
  });
  const joinAsUser = useMutation({
    mutationFn: () => api.post("/api/party/join-link", { link }),
    onSuccess: () => navigate("/", { replace: true }),
  });
  const error = join.error ?? joinAsUser.error;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    join.mutate({ link, name: name.trim() || null });
  }

  return (
    <AuthLayout title={t("title", { name: host })} subtitle={t("subtitle")}>
      {me.data && (
        <>
          <Button
            variant="primary"
            size="lg"
            className="mt-6 w-full"
            disabled={joinAsUser.isPending}
            onClick={() => joinAsUser.mutate()}
          >
            {t("asUser", { name: me.data.username })}
          </Button>
          <p className="mt-6 text-center text-sm text-text/75">{t("asGuest")}</p>
        </>
      )}
      <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
        <div>
          <label htmlFor="guest-name" className="block text-sm font-medium">
            {t("name")}
          </label>
          <input
            id="guest-name"
            className="field mt-1.5"
            value={name}
            maxLength={30}
            autoComplete="nickname"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          variant={me.data ? "tonal" : "primary"}
          size="lg"
          className="w-full"
          disabled={join.isPending}
        >
          {name.trim() === "" ? t("anonymous") : t("join")}
        </Button>
      </form>
      {error && (
        <p className="mt-4 text-sm text-danger" role="alert">
          {errorMessage(error, locale)}
        </p>
      )}
    </AuthLayout>
  );
}

function GuestCover({ track, className }: { track: GuestTrack; className: string }) {
  if (track.cover_id === null) {
    return (
      <div className={`flex items-center justify-center rounded-xl bg-surface-hover text-text-muted ${className}`}>
        <Music size={18} aria-hidden="true" />
      </div>
    );
  }
  return (
    <img
      src={`/api/party-guest/covers/${track.cover_id}?size=120`}
      alt=""
      loading="lazy"
      className={`rounded-xl object-cover ${className}`}
    />
  );
}

function GuestParty({ view }: { view: GuestView }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const showToast = useToast((state) => state.show);
  const [text, setText] = useState("");
  const query = useDebounced(text.trim(), 250);
  const search = useQuery({
    queryKey: ["party-guest", "search", query],
    queryFn: () => api.get<GuestTrack[]>(`/api/party-guest/search?q=${encodeURIComponent(query)}`),
    enabled: query !== "",
    placeholderData: (previous) => previous,
  });
  const update = {
    onSuccess: (next: GuestView) => queryClient.setQueryData(VIEW_KEY, next),
    onError: (error: Error) => {
      showToast(errorMessage(error, locale));
      void queryClient.invalidateQueries({ queryKey: VIEW_KEY, exact: true });
    },
  };
  const add = useMutation({
    mutationFn: (track: GuestTrack) => api.post<GuestView>("/api/party-guest/queue", { track_id: track.id }),
    ...update,
    onSuccess: (next, track) => {
      update.onSuccess(next);
      showToast(t("added", { title: track.title }));
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete<GuestView>(`/api/party-guest/queue/${id}`),
    ...update,
  });
  const leave = useMutation({
    mutationFn: () => api.post("/api/party-guest/leave"),
    onSettled: () => queryClient.setQueryData(VIEW_KEY, null),
  });
  const waiting = new Set(view.upcoming.map((entry) => entry.track.id));
  const { current, songs_left: left } = view;

  useEffect(() => {
    document.title = t("title", { name: view.host_name });
  }, [t, view.host_name]);

  function addedBy(entry: GuestEntry): string | null {
    if (entry.mine) return t("mine");
    return entry.added_by === null ? null : t("by", { name: entry.added_by.name ?? t("guest") });
  }

  return (
    <div className="min-h-dvh bg-linear-to-b from-hero to-canvas to-60% pr-[env(safe-area-inset-right)] pb-[calc(2rem+env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)]">
      <StatusBarInset />
      <div className="mx-auto w-full max-w-xl px-4">
        <header className="flex items-center gap-2.5 py-4">
          <Logo className="h-8 w-8 shrink-0 text-accent" />
          <h1 className="min-w-0 flex-1 truncate text-xl!">{t("title", { name: view.host_name })}</h1>
          <Button variant="ghost" size="sm" disabled={leave.isPending} onClick={() => leave.mutate()}>
            {t("leave")}
          </Button>
        </header>

        <section aria-label={t("playing")}>
          {current === null ? (
            <p className="text-text/75">{t("nothing")}</p>
          ) : (
            <div className="flex items-center gap-4">
              <GuestCover track={current.track} className="size-20 shrink-0" />
              <div className="min-w-0">
                <p className="text-sm text-text/75">{t(view.is_playing ? "playing" : "paused")}</p>
                <p className="line-clamp-2 text-lg leading-tight font-semibold wrap-anywhere">{current.track.title}</p>
                <p className="truncate text-text/75">{current.track.artist}</p>
              </div>
            </div>
          )}
        </section>

        <form role="search" className="mt-6" onSubmit={(event) => event.preventDefault()}>
          <div className="flex h-12 items-center rounded-full bg-surface-raised pl-4.5 focus-within:outline-2 focus-within:outline-accent">
            <Search size={20} aria-hidden="true" className="shrink-0 text-text-muted" />
            <input
              type="search"
              aria-label={t("search")}
              placeholder={t("search")}
              value={text}
              maxLength={200}
              onChange={(event) => setText(event.target.value)}
              className="h-full min-w-0 flex-1 appearance-none bg-transparent px-3 outline-none placeholder:text-text-muted [&::-webkit-search-cancel-button]:hidden"
            />
            {text !== "" && (
              <IconButton label={t("clear")} onClick={() => setText("")}>
                <X size={18} aria-hidden="true" />
              </IconButton>
            )}
          </div>
          <p className="mt-2 px-2 text-sm text-text/75">
            {left === 0 ? t("leftNone") : left === 1 ? t("leftOne") : t("left", { count: left })}
          </p>
        </form>

        {query !== "" ? (
          <ul className="mt-3" aria-busy={search.isFetching}>
            {search.isError && <li className="px-2 text-sm text-danger">{errorMessage(search.error, locale)}</li>}
            {search.data?.length === 0 && <li className="px-2 text-text-muted">{t("noResults")}</li>}
            {search.data?.map((track) => (
              <GuestRow key={track.id} track={track} note={null}>
                {waiting.has(track.id) ? (
                  <span role="img" aria-label={t("isAdded")} className="flex size-11 items-center justify-center text-accent">
                    <Check size={20} aria-hidden="true" />
                  </span>
                ) : (
                  <IconButton
                    label={t("add", { title: track.title })}
                    variant="tonal"
                    disabled={left === 0 || add.isPending}
                    onClick={() => add.mutate(track)}
                  >
                    <Plus size={20} aria-hidden="true" />
                  </IconButton>
                )}
              </GuestRow>
            ))}
          </ul>
        ) : (
          <section className="mt-6">
            <h2>{t("upcoming")}</h2>
            {view.upcoming.length === 0 && <p className="mt-2 text-text-muted">{t("empty")}</p>}
            <ul className="mt-2">
              {view.upcoming.map((entry) => (
                <GuestRow key={entry.id} track={entry.track} note={addedBy(entry)}>
                  {entry.mine && (
                    <IconButton
                      label={t("remove", { title: entry.track.title })}
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(entry.id)}
                    >
                      <X size={18} aria-hidden="true" />
                    </IconButton>
                  )}
                </GuestRow>
              ))}
            </ul>
          </section>
        )}
      </div>
      <ToastViewport />
    </div>
  );
}

function GuestRow({ track, note, children }: { track: GuestTrack; note: string | null; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-1.5">
      <GuestCover track={track} className="size-12 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold">{track.title}</div>
        <div className="truncate text-sm text-text-muted">
          {track.artist}
          {note !== null && ` · ${note}`}
        </div>
      </div>
      <span className="text-sm text-text-muted tabular-nums">{formatDuration(track.duration_s)}</span>
      {children}
    </li>
  );
}
