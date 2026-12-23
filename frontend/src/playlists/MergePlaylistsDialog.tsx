/** Joins a playlist with others of the library, in a new playlist or in this one. The others stay as they are. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Playlist, PlaylistMerge } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";

const messages = defineMessages({
  en: {
    heading: "Merge playlists",
    hint: "Which playlists should be merged with “{name}”? They stay as they are, and no track appears twice.",
    trackCount: "{count} tracks",
    empty: "There are no other playlists in your library.",
    target: "Merge into",
    intoNew: "A new playlist",
    intoThis: "This playlist",
    nameLabel: "Name of the new playlist",
    cancel: "Cancel",
    merge: "Merge",
    result: "{added} tracks added, {skipped} duplicates skipped",
  },
  de: {
    heading: "Playlists zusammenfügen",
    hint: "Welche Playlists sollen mit „{name}“ zusammengefügt werden? Sie bleiben unverändert, und kein Titel kommt doppelt vor.",
    trackCount: "{count} Titel",
    empty: "In deiner Bibliothek gibt es keine anderen Playlists.",
    target: "Zusammenfügen in",
    intoNew: "Eine neue Playlist",
    intoThis: "Diese Playlist",
    nameLabel: "Name der neuen Playlist",
    cancel: "Abbrechen",
    merge: "Zusammenfügen",
    result: "{added} Titel hinzugefügt, {skipped} doppelte übersprungen",
  },
});

interface MergePlaylistsDialogProps {
  onClose: () => void;
  playlist: Playlist;
}

/** Mounted only while it is open. */
export function MergePlaylistsDialog({ onClose, playlist }: MergePlaylistsDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  /** In the order they were ticked, which is also the order of their tracks. */
  const [chosen, setChosen] = useState<Playlist[]>([]);
  const [intoThis, setIntoThis] = useState(false);
  const [typedName, setTypedName] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  });
  const others = query.data?.filter((other) => other.id !== playlist.id);
  const name = typedName ?? [playlist, ...chosen].map((source) => source.name).join(" + ").slice(0, 100);

  const merge = useMutation({
    mutationFn: () => {
      const ids = chosen.map((source) => source.id);
      return api.post<PlaylistMerge>(
        "/api/playlists/merge",
        intoThis
          ? { source_ids: ids, target_id: playlist.id }
          : { source_ids: [playlist.id, ...ids], name: name.trim() },
      );
    },
    onSuccess: ({ playlist: target, added, skipped }) => {
      void queryClient.invalidateQueries({ queryKey: ["playlist", target.id] });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
      useToast.getState().show(t("result", { added, skipped }));
      onClose();
      if (target.id !== playlist.id) navigate(`/playlists/${target.id}`);
    },
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("heading")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={chosen.length === 0 || (!intoThis && name.trim() === "") || merge.isPending}
            onClick={() => merge.mutate()}
          >
            {t("merge")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm wrap-anywhere text-text-muted">{t("hint", { name: playlist.name })}</p>
        {query.isPending && <Spinner className="h-5 w-5" />}
        {query.error && <p className="text-sm text-danger">{errorMessage(query.error, locale)}</p>}
        {others?.length === 0 && <p className="text-sm text-text-muted">{t("empty")}</p>}
        {others !== undefined && others.length > 0 && (
          <ul className="-mx-3 max-h-72 overflow-y-auto">
            {others.map((other) => (
              <li key={other.id}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl px-3 py-1.5 hover:bg-surface-raised">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0"
                    checked={chosen.some((source) => source.id === other.id)}
                    onChange={(event) => {
                      const rest = chosen.filter((source) => source.id !== other.id);
                      setChosen(event.target.checked ? [...rest, other] : rest);
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{other.name}</span>
                  <span className="shrink-0 text-xs text-text-muted">
                    {t("trackCount", { count: other.track_count })}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {playlist.can_add && (
          <fieldset>
            <legend className="text-sm text-text-muted">{t("target")}</legend>
            {[false, true].map((value) => (
              <label key={String(value)} className="flex min-h-11 items-center gap-3 text-sm font-medium">
                <input
                  type="radio"
                  name="merge-playlists-target"
                  checked={intoThis === value}
                  onChange={() => setIntoThis(value)}
                />
                {value ? t("intoThis") : t("intoNew")}
              </label>
            ))}
          </fieldset>
        )}
        {!intoThis && (
          <div>
            <label className="block text-sm text-text-muted" htmlFor="merge-playlists-name">
              {t("nameLabel")}
            </label>
            <input
              id="merge-playlists-name"
              className="field mt-1.5"
              maxLength={100}
              value={name}
              onChange={(event) => setTypedName(event.target.value)}
            />
          </div>
        )}
        {merge.error && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(merge.error, locale)}
          </p>
        )}
      </div>
    </Dialog>
  );
}
