/** Dialog that lists the library playlists and adds a track to the chosen one, or to a new playlist. */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Playlist, Track } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { useAddToPlaylist, useCreatePlaylist } from "./mutations";

const messages = defineMessages({
  en: {
    heading: "Add to playlist",
    trackCount: "{count} tracks",
    empty: "No playlists yet.",
    newPlaylist: "New playlist",
    create: "Create",
    added: "Added to {name}",
    alreadyIn: "Already in {name}",
  },
  de: {
    heading: "Zu Playlist hinzufügen",
    trackCount: "{count} Titel",
    empty: "Noch keine Playlists.",
    newPlaylist: "Neue Playlist",
    create: "Erstellen",
    added: "Zu {name} hinzugefügt",
    alreadyIn: "{name} enthält den Titel schon",
  },
});

interface AddToPlaylistDialogProps {
  open: boolean;
  onClose: () => void;
  track: Track;
}

export function AddToPlaylistDialog({ open, onClose, track }: AddToPlaylistDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const show = useToast((state) => state.show);
  const add = useAddToPlaylist();
  const create = useCreatePlaylist();
  const [newName, setNewName] = useState("");
  const creating = useRef(false);

  useEffect(() => {
    if (!open) return;
    add.reset();
    create.reset();
    creating.current = false;
    setNewName("");
  }, [open]);

  const query = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
    enabled: open,
  });

  function addTo(playlist: Playlist) {
    add.mutate(
      { playlistId: playlist.id, trackIds: [track.id] },
      {
        onSuccess: (result) => {
          show(result.skipped > 0 ? t("alreadyIn", { name: playlist.name }) : t("added", { name: playlist.name }));
          onClose();
        },
        onSettled: () => {
          creating.current = false;
        },
      },
    );
  }

  function createAndAdd() {
    if (creating.current || create.isPending || add.isPending) return;
    const name = newName.trim();
    if (name === "") return;
    creating.current = true;
    create.mutate(name, {
      onSuccess: (playlist) => addTo(playlist),
      onError: () => {
        creating.current = false;
      },
    });
  }

  const error = add.error ?? create.error;

  return (
    <Dialog open={open} onClose={onClose} title={t("heading")}>
      <div className="space-y-3">
        {query.isPending && <Spinner className="h-5 w-5" />}
        {query.isError && <p className="text-sm text-red-400">{errorMessage(query.error, locale)}</p>}
        {query.data && query.data.length === 0 && <p className="text-sm text-text-muted">{t("empty")}</p>}
        {query.data && query.data.length > 0 && (
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {query.data.map((playlist) => (
              <li key={playlist.id}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  disabled={!playlist.can_add || add.isPending || create.isPending}
                  onClick={() => addTo(playlist)}
                >
                  <span className="min-w-0 flex-1 truncate text-left">{playlist.name}</span>
                  <span className="text-xs text-text-muted">{t("trackCount", { count: playlist.track_count })}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="border-t border-surface-hover pt-3">
          <label className="block text-sm text-text-muted" htmlFor="new-playlist-name">
            {t("newPlaylist")}
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="new-playlist-name"
              className="min-w-0 flex-1 rounded border border-surface-hover bg-surface px-2 py-1.5 text-sm"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  createAndAdd();
                }
              }}
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={newName.trim() === "" || create.isPending || add.isPending}
              onClick={createAndAdd}
            >
              {t("create")}
            </Button>
          </div>
        </div>
        {error && <p className="text-sm text-red-400">{errorMessage(error, locale)}</p>}
      </div>
    </Dialog>
  );
}
