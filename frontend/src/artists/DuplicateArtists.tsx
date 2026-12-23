/** "Possible duplicates" of the artist list: a chip while there are some, and the dialog that settles each pair. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Merge } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Artist, ArtistPair } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";

const messages = defineMessages({
  en: {
    chip: "Possible duplicates ({count})",
    heading: "Possible duplicates",
    hint: "Choose the name that stays. All tracks and albums of the other one move there, for everyone on this server.",
    tracks: "{count} tracks",
    keep: "Keep {name}",
    distinct: "Not the same",
    merge: "Merge",
    merged: "“{source}” is now part of “{target}”",
    done: "Done",
    none: "No more duplicates.",
  },
  de: {
    chip: "Mögliche Doppelte ({count})",
    heading: "Mögliche Doppelte",
    hint: "Wähle den Namen, der bleibt. Alle Titel und Alben des anderen wandern dorthin, für alle auf diesem Server.",
    tracks: "{count} Titel",
    keep: "{name} behalten",
    distinct: "Sind verschieden",
    merge: "Zusammenführen",
    merged: "„{source}“ gehört jetzt zu „{target}“",
    done: "Fertig",
    none: "Keine Doppelten mehr.",
  },
});

const queryKey = ["artists", "duplicates"];

export function DuplicateArtists() {
  const t = useT(messages);
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey, queryFn: () => api.get<ArtistPair[]>("/api/artists/duplicates") });
  const pairs = query.data ?? [];

  return (
    <>
      {pairs.length > 0 && (
        <button type="button" className="chip" onClick={() => setOpen(true)}>
          <Merge size={18} aria-hidden="true" />
          {t("chip", { count: pairs.length })}
        </button>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("heading")}
        footer={
          <Button variant={pairs.length === 0 ? "primary" : "ghost"} onClick={() => setOpen(false)}>
            {t("done")}
          </Button>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-text-muted">{t(pairs.length === 0 ? "none" : "hint")}</p>
          <ul className="space-y-3">
            {pairs.map(({ artists }) => (
              <Pair key={artists.map((artist) => artist.id).sort().join("-")} artists={artists} />
            ))}
          </ul>
        </div>
      </Dialog>
    </>
  );
}

function Pair({ artists }: ArtistPair) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [keptId, setKeptId] = useState(artists[0].id);
  const target = artists.find((artist) => artist.id === keptId) ?? artists[0];
  const source = artists.find((artist) => artist !== target) ?? artists[1];

  const merge = useMutation({
    mutationFn: () => api.post<Artist>(`/api/artists/${source.id}/merge`, { into_id: target.id }),
    onSuccess: () => {
      useToast.getState().show(t("merged", { source: source.name, target: target.name }));
      const keys = [["artists"], ["artist"], ["albums"], ["album"], ["tracks"], ["search"]];
      return Promise.all(keys.map((key) => queryClient.invalidateQueries({ queryKey: key })));
    },
  });
  const distinct = useMutation({
    mutationFn: () => api.post<void>(`/api/artists/${source.id}/distinct`, { other_id: target.id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  const busy = merge.isPending || distinct.isPending;
  const error = merge.error ?? distinct.error;

  return (
    <li className="space-y-3 rounded-2xl bg-surface-raised p-3">
      {artists.map((artist) => (
        <label key={artist.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-1">
          <input
            type="radio"
            className="size-5 shrink-0"
            aria-label={t("keep", { name: artist.name })}
            checked={artist === target}
            disabled={busy}
            onChange={() => setKeptId(artist.id)}
          />
          <span className="min-w-0 flex-1 font-medium wrap-anywhere">{artist.name}</span>
          <span className="shrink-0 text-sm text-text-muted">{t("tracks", { count: artist.track_count })}</span>
        </label>
      ))}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={() => distinct.mutate()}>
          {t("distinct")}
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => merge.mutate()}>
          {t("merge")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(error, locale)}
        </p>
      )}
    </li>
  );
}
