/**
 * Likes and changes of playlists: they go to the server at once or, without a connection, as soon as there is one. The
 * server can take each of them twice, because an answer may get lost.
 */
import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { defineMessages, translator, useLocale } from "../i18n";
import { ApiError, api, isUnreachable } from "../lib/api";
import { useConnection } from "../lib/connection";
import type { Me, Playlist, PlaylistDetail } from "../lib/types";
import { TOPIC_KEYS } from "../events/topics";
import { useToast } from "../ui/Toast";
import { mergedOrder, type Change, type ChangeContent } from "./changes";
import { syncOffline } from "./sync";
import {
  addWaiting,
  openWaiting,
  playlistMade,
  realPlaylistId,
  removeWaiting,
  setUnderway,
  useWaiting,
} from "./waitingChanges";

const messages = defineMessages({
  en: {
    refused: "{count} changes from the time without a connection were not possible any more.",
    refusedOne: "A change from the time without a connection was not possible any more.",
  },
  de: {
    refused: "{count} Änderungen aus der Zeit ohne Verbindung waren nicht mehr möglich.",
    refusedOne: "Eine Änderung aus der Zeit ohne Verbindung war nicht mehr möglich.",
  },
});

let lastId = 0;

/** Negative, and different in every tab. */
function localId(): number {
  lastId = Math.max(lastId + 1, Date.now() * 1000 + Math.floor(Math.random() * 1000));
  return -lastId;
}

function toChange(content: ChangeContent): Change {
  const change = { ...content, uid: crypto.randomUUID(), at: new Date().toISOString() };
  return "playlist_id" in change ? { ...change, playlist_id: realPlaylistId(change.playlist_id) } : change;
}

/** The answer of the server, which only a new playlist needs. */
async function send(change: Change): Promise<Playlist | null> {
  if (change.type === "like") {
    const path = `/api/likes/${change.track.id}`;
    await (change.liked ? api.put(path) : api.delete(path));
    return null;
  }
  if (change.type === "create") {
    const { name, description, visibility } = change.playlist;
    return api.post<Playlist>("/api/playlists", { name, description, visibility, key: change.uid });
  }
  const path = `/api/playlists/${change.playlist_id}`;
  if (change.type === "edit") await api.patch(path, change.fields);
  else if (change.type === "delete") await api.delete(path);
  else if (change.type === "add") await api.post(`${path}/tracks`, { track_ids: [change.track.id] });
  else if (change.type === "remove") await api.delete(`${path}/tracks`, { track_ids: [change.track_id] });
  else {
    const { entries } = await api.getFresh<PlaylistDetail>(path);
    const current = entries.map((entry) => entry.track.id);
    const wanted = mergedOrder(change.track_ids, current);
    if (wanted.some((id, position) => id !== current[position])) {
      await api.patch(`${path}/tracks/order`, { track_ids: wanted });
    }
  }
  return null;
}

/** The server could not take it now, but will. */
function isTemporary(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500 || [401, 429].includes(error.status);
}

/** Whoever takes something away wanted it gone. */
function isDone(change: Change, error: unknown): boolean {
  const takesAway = change.type === "delete" || change.type === "remove" || (change.type === "like" && !change.liked);
  return takesAway && error instanceof ApiError && error.status === 404;
}

const RETRY_MS = 30_000;

let sending: Promise<void> | null = null;
let again: ReturnType<typeof setTimeout> | undefined;

async function sendAll(queryClient: QueryClient): Promise<void> {
  const user = useWaiting.getState().userId;
  let arrived = 0;
  let refused = 0;
  try {
    for (;;) {
      const { userId, waiting } = useWaiting.getState();
      const change = waiting[0];
      if (change === undefined || userId !== user || !useConnection.getState().online) break;
      setUnderway(change.uid);
      try {
        const made = await send(change);
        if (useWaiting.getState().userId !== user) return;
        if (made !== null && change.type === "create") playlistMade(change.uid, change.playlist_id, made.id);
        else removeWaiting(change.uid);
      } catch (error) {
        if (isTemporary(error)) break;
        // It would never get through and block the others.
        removeWaiting(change.uid);
        if (!isDone(change, error)) refused += 1;
      }
      arrived += 1;
    }
  } finally {
    setUnderway(null);
  }
  if (arrived === 0) return;
  if (refused > 0) {
    const t = translator(messages, useLocale.getState().locale);
    useToast.getState().show(refused === 1 ? t("refusedOne") : t("refused", { count: refused }));
  }
  for (const queryKey of TOPIC_KEYS.library) void queryClient.invalidateQueries({ queryKey });
  // Now the server knows what the downloaded lists contain.
  void syncOffline();
}

/** Send what waits, one after the other in the order it was done. What does not arrive goes on waiting. */
export function sendWaitingChanges(queryClient: QueryClient): Promise<void> {
  if (again !== undefined) clearTimeout(again);
  again = undefined;
  sending ??= sendAll(queryClient).finally(() => {
    sending = null;
    // The connection seems to be there, only this did not work: nothing else would try again.
    const { userId, waiting } = useWaiting.getState();
    if (userId !== null && waiting.length > 0 && useConnection.getState().online) {
      again = setTimeout(() => void sendWaitingChanges(queryClient), RETRY_MS);
    }
  });
  return sending;
}

/** Resolves when the server knows the change or it waits; throws when the server refuses it. */
async function submit(queryClient: QueryClient, content: ChangeContent): Promise<Playlist | null> {
  const change = toChange(content);
  const local = change.type === "create" ? change.playlist : null;
  const { online } = useConnection.getState();
  // Behind what waits already: it may be about a playlist that the server does not know yet.
  if (!online || useWaiting.getState().waiting.length > 0) {
    addWaiting(change);
    if (online) void sendWaitingChanges(queryClient);
    return local;
  }
  try {
    return await send(change);
  } catch (error) {
    if (useWaiting.getState().userId === null || !isUnreachable(error)) throw error;
    addWaiting(change);
    return local;
  }
}

export function useSubmitChange(): (content: ChangeContent) => Promise<Playlist | null> {
  const queryClient = useQueryClient();
  return (content) => submit(queryClient, content);
}

/** Without a connection it is a playlist of this device until the server knows it. */
export function useMakePlaylist(): (name: string) => Promise<Playlist> {
  const queryClient = useQueryClient();
  return async (name) => {
    const id = localId();
    const now = new Date().toISOString();
    const me = queryClient.getQueryData<Me>(["me"]);
    const playlist: Playlist = {
      id,
      name,
      description: "",
      visibility: "private",
      owner: { id: me?.id ?? 0, username: me?.username ?? "" },
      track_count: 0,
      duration_s: 0,
      cover_youtube_ids: [],
      has_custom_cover: false,
      followed: false,
      is_owner: true,
      can_add: true,
      can_reorder: true,
      created_at: now,
      updated_at: now,
      last_played_at: null,
    };
    return (await submit(queryClient, { type: "create", playlist_id: id, playlist })) ?? playlist;
  };
}

export function useWaitingChanges(userId: number | null): void {
  const queryClient = useQueryClient();
  const online = useConnection((state) => state.online);
  const opened = useRef<number | null>(null);
  // Before the first page asks for something: its answer has to contain what waits.
  if (opened.current !== userId) {
    opened.current = userId;
    openWaiting(userId);
  }
  useEffect(() => {
    if (online && userId !== null) void sendWaitingChanges(queryClient);
  }, [online, userId, queryClient]);
}
