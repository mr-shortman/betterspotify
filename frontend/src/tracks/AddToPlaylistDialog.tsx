/** The playlists of the library as checkboxes: ticked are those that have the track. Every change counts at once. */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Playlist, Track, TrackPlaylist } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { useCreatePlaylist, useSetInPlaylist } from "./mutations";

const messages = defineMessages({
  en: {
    heading: "Playlists",
    hint: "Tick every playlist that should have “{title}”.",
    trackCount: "{count} tracks",
    addedByOther: "Added by someone else",
    empty: "No playlists yet.",
    newPlaylist: "New playlist",
    create: "Create",
    done: "Done",
    added: "Added “{title}” to “{playlist}”",
  },
  de: {
    heading: "Playlists",
    hint: "Hake alle Playlists an, in denen „{title}“ sein soll.",
    trackCount: "{count} Titel",
    addedByOther: "Von jemand anderem hinzugefügt",
    empty: "Noch keine Playlists.",
    newPlaylist: "Neue Playlist",
    create: "Erstellen",
    done: "Fertig",
    added: "„{title}“ zu „{playlist}“ hinzugefügt",
  },
});

interface AddToPlaylistDialogProps {
  open: boolean;
  onClose: () => void;
  track: Track;
}

export function AddToPlaylistDialog({ open, onClose, track }: AddToPlaylistDialogProps) {
  // Mounted only while it is open, so that every time starts without old errors and in the current order.
  return open ? <OpenDialog onClose={onClose} track={track} /> : null;
}

function OpenDialog({ onClose, track }: Omit<AddToPlaylistDialogProps, "open">) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const setInPlaylist = useSetInPlaylist();
  const create = useCreatePlaylist();
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<unknown>(null);
  /** What the user chose and the server has not confirmed yet. */
  const [pending, setPending] = useState<ReadonlyMap<number, boolean>>(new Map());
  const creating = useRef(false);

  const playlistsQuery = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  });
  const membersKey = ["playlists", "track", track.id];
  const membersQuery = useQuery({
    queryKey: membersKey,
    queryFn: () => api.get<TrackPlaylist[]>(`/api/tracks/${track.id}/playlists`),
  });

  // The library lists the last changed playlist first; here no row may move away under the finger.
  const order = useRef<number[]>([]);
  const editable = (playlistsQuery.data ?? []).filter((playlist) => playlist.can_add);
  const added = editable.filter((playlist) => !order.current.includes(playlist.id)).map((playlist) => playlist.id);
  useEffect(() => {
    if (added.length > 0) order.current = [...added, ...order.current];
  });
  const positions = [...added, ...order.current];
  const playlists = [...editable].sort((a, b) => positions.indexOf(a.id) - positions.indexOf(b.id));
  const members = new Map((membersQuery.data ?? []).map((entry) => [entry.playlist_id, entry]));

  async function toggle({ id: playlistId, name }: Playlist, wanted: boolean) {
    if (pending.has(playlistId)) return;
    setError(null);
    setPending((current) => new Map(current).set(playlistId, wanted));
    // An answer that is on its way does not know this change yet.
    await queryClient.cancelQueries({ queryKey: membersKey });
    try {
      await setInPlaylist.mutateAsync({ playlistId, trackId: track.id, wanted });
      queryClient.setQueryData<TrackPlaylist[]>(membersKey, (current = []) => {
        const others = current.filter((entry) => entry.playlist_id !== playlistId);
        return wanted ? [...others, { playlist_id: playlistId, can_remove: true }] : others;
      });
      if (wanted) useToast.getState().show(t("added", { title: track.title, playlist: name }));
    } catch (failure) {
      setError(failure);
    } finally {
      setPending((current) => {
        const next = new Map(current);
        next.delete(playlistId);
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
    }
  }

  async function createAndAdd() {
    const name = newName.trim();
    if (creating.current || name === "") return;
    creating.current = true;
    setError(null);
    try {
      const playlist = await create.mutateAsync(name);
      setNewName("");
      await toggle(playlist, true);
    } catch (failure) {
      setError(failure);
    } finally {
      creating.current = false;
    }
  }

  const loadError = playlistsQuery.error ?? membersQuery.error;
  const loaded = playlistsQuery.data !== undefined && membersQuery.data !== undefined;

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("heading")}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t("done")}
        </Button>
      }
    >
      <div className="space-y-3">
        <p className="text-sm wrap-anywhere text-text-muted">{t("hint", { title: track.title })}</p>
        {!loaded && loadError === null && <Spinner className="h-5 w-5" />}
        {loadError !== null && <p className="text-sm text-danger">{errorMessage(loadError, locale)}</p>}
        {loaded && playlists.length === 0 && <p className="text-sm text-text-muted">{t("empty")}</p>}
        {loaded && playlists.length > 0 && (
          <ul className="-mx-3 max-h-72 overflow-y-auto">
            {playlists.map((playlist) => {
              const member = members.get(playlist.id);
              const locked = member !== undefined && !member.can_remove;
              return (
                <li key={playlist.id}>
                  <label
                    className={`flex min-h-11 items-center gap-3 rounded-2xl px-3 py-1.5 ${
                      locked ? "opacity-60" : "cursor-pointer hover:bg-surface-raised"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="size-5 shrink-0"
                      checked={pending.get(playlist.id) ?? member !== undefined}
                      disabled={locked}
                      onChange={(event) => void toggle(playlist, event.target.checked)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{playlist.name}</span>
                      {locked && <span className="block text-xs text-text-muted">{t("addedByOther")}</span>}
                    </span>
                    <span className="shrink-0 text-xs text-text-muted">
                      {t("trackCount", { count: playlist.track_count })}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <div>
          <label className="block text-sm text-text-muted" htmlFor="new-playlist-name">
            {t("newPlaylist")}
          </label>
          <div className="mt-1 flex items-center gap-2">
            <input
              id="new-playlist-name"
              className="field min-w-0 flex-1"
              maxLength={100}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void createAndAdd();
                }
              }}
            />
            <Button disabled={newName.trim() === "" || create.isPending} onClick={() => void createAndAdd()}>
              {t("create")}
            </Button>
          </div>
        </div>
        {error !== null && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(error, locale)}
          </p>
        )}
      </div>
    </Dialog>
  );
}
