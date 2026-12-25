import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import type { Playlist, PlaylistDetail, Track, TrackPlaylist } from "../lib/types";
import { fakeTrack } from "../test/fakePlayerServer";
import { mockFetch } from "../test/render";
import { useToast } from "../ui/Toast";
import { useMakePlaylist, useSubmitChange, useWaitingChanges } from "./sendChanges";
import { useOffline } from "./store";
import { playlistContext, useWaiting } from "./waitingChanges";

const road: Playlist = {
  id: 5,
  name: "Road trip",
  description: "",
  visibility: "private",
  owner: { id: 1, username: "ann" },
  track_count: 2,
  duration_s: 0,
  cover_youtube_ids: [],
  has_custom_cover: false,
  followed: false,
  is_owner: true,
  can_add: true,
  can_reorder: true,
  created_at: "x",
  updated_at: "x",
};
const detail = (ids: number[]): PlaylistDetail => ({
  ...road,
  entries: ids.map((id, position) => ({
    track: fakeTrack(id),
    position,
    added_by: null,
    added_at: "x",
    can_remove: true,
  })),
});
const songs = ({ entries }: PlaylistDetail) => entries.map((entry) => entry.track.id);

let sent: [string, unknown][];
let answers: Record<string, () => unknown>;

/** Every request that changes something is written down; 204 unless a test says something else. */
function record(...requests: string[]) {
  return Object.fromEntries(
    requests.map((request) => [
      request,
      (init?: RequestInit) => {
        sent.push([request, init?.body === undefined ? null : JSON.parse(String(init.body))]);
        return answers[request]?.() ?? new Response(null, { status: 204 });
      },
    ]),
  );
}

function setOnline(online: boolean) {
  act(() => useConnection.setState({ online, offlineMode: !online }));
}

function app() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => {
      useWaitingChanges(1);
      return { submit: useSubmitChange(), make: useMakePlaylist() };
    },
    { wrapper },
  );
}

const allSent = () => waitFor(() => expect(useWaiting.getState().waiting).toEqual([]));

beforeEach(() => {
  localStorage.clear();
  sent = [];
  answers = {};
  mockFetch({
    "GET /api/health": () => ({}),
    "GET /api/likes": () => [fakeTrack(1)],
    "GET /api/playlists/5": () => detail([1, 2, 4]),
    "GET /api/playlists/77": () => ({ ...detail([]), id: 77 }),
    ...record(
      "PUT /api/likes/9",
      "DELETE /api/likes/9",
      "DELETE /api/likes/8",
      "POST /api/playlists",
      "POST /api/playlists/77/tracks",
      "POST /api/playlists/5/tracks",
      "DELETE /api/playlists/5/tracks",
      "PATCH /api/playlists/5/tracks/order",
      "PATCH /api/playlists/5",
      "DELETE /api/playlists/77",
    ),
  });
  useOffline.setState({
    userId: 1,
    sources: [
      { key: "liked", type: "liked", id: null, name: "", tracks: [fakeTrack(1)] },
      { key: "playlist:5", type: "playlist", id: 5, name: "", tracks: [fakeTrack(1), fakeTrack(2)], playlist: road },
    ],
    available: new Set([1, 2].map((id) => fakeTrack(id).youtube_id)),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  useConnection.setState({ online: true, offlineMode: false });
  useOffline.setState({ userId: null, sources: [], available: new Set() });
  useWaiting.setState({ userId: null, waiting: [], ids: {} });
});

describe("changes without a connection", () => {
  it("go to the server at once when there is one", async () => {
    const { result } = app();
    await result.current.submit({ type: "like", track: fakeTrack(9), liked: true });
    expect(sent).toEqual([["PUT /api/likes/9", null]]);
    expect(localStorage).toHaveLength(0);
  });

  it("wait, show on every page, and survive a restart of the app", async () => {
    setOnline(false);
    const { result, unmount } = app();
    await act(async () => {
      await result.current.submit({ type: "like", track: fakeTrack(9), liked: true });
      await result.current.submit({ type: "add", playlist_id: 5, track: fakeTrack(9) });
      await result.current.submit({ type: "remove", playlist_id: 5, track_id: 1 });
      await result.current.submit({ type: "order", playlist_id: 5, track_ids: [9, 2] });
      await result.current.submit({ type: "edit", playlist_id: 5, fields: { name: "Trip" } });
    });
    expect(sent).toEqual([]);
    unmount();
    useWaiting.setState({ userId: null, waiting: [], ids: {} });
    app();

    expect((await api.get<Track[]>("/api/likes")).map((track) => [track.id, track.liked])).toEqual([
      [9, true],
      [1, fakeTrack(1).liked],
    ]);
    const shown = await api.get<PlaylistDetail>("/api/playlists/5");
    expect([shown.name, songs(shown)]).toEqual(["Trip", [9, 2]]);
    expect(await api.get<TrackPlaylist[]>("/api/tracks/9/playlists")).toEqual([{ playlist_id: 5, can_remove: true }]);
    expect(await api.get<TrackPlaylist[]>("/api/tracks/1/playlists")).toEqual([]);

    setOnline(true);
    await allSent();
    expect(sent).toEqual([
      ["PUT /api/likes/9", null],
      ["POST /api/playlists/5/tracks", { track_ids: [9] }],
      ["DELETE /api/playlists/5/tracks", { track_ids: [1] }],
      // The server has not got 9 here, but 1 and 4, which somebody else added: they stay at the end.
      ["PATCH /api/playlists/5/tracks/order", { track_ids: [2, 1, 4] }],
      ["PATCH /api/playlists/5", { name: "Trip" }],
    ]);
    expect(localStorage).toHaveLength(0);
  });

  it("make a playlist that gets its id later", async () => {
    setOnline(false);
    const { result } = app();
    let made!: Playlist;
    await act(async () => {
      made = await result.current.make("Mix");
      await result.current.submit({ type: "add", playlist_id: made.id, track: fakeTrack(1) });
    });
    expect(made.id).toBeLessThan(0);
    expect(songs(await api.get<PlaylistDetail>(`/api/playlists/${made.id}`))).toEqual([1]);
    expect((await api.get<Playlist[]>("/api/playlists?scope=library")).map((list) => list.name)).toEqual([
      "Mix",
      "Road trip",
    ]);
    // The server would refuse a play from a playlist it does not know.
    expect(playlistContext(made.id)).toEqual({ type: null, id: null });

    answers["POST /api/playlists"] = () => ({ ...road, id: 77 });
    setOnline(true);
    await allSent();
    expect(sent.map(([request]) => request)).toEqual(["POST /api/playlists", "POST /api/playlists/77/tracks"]);
    expect(sent[0]![1]).toMatchObject({ name: "Mix", key: expect.any(String) as string });
    // Pages that are still open ask for the old one.
    expect((await api.get<PlaylistDetail>(`/api/playlists/${made.id}`)).id).toBe(77);
    expect(playlistContext(made.id)).toEqual({ type: "playlist", id: 77 });
    await act(() => result.current.submit({ type: "delete", playlist_id: made.id }));
    expect(sent.at(-1)).toEqual(["DELETE /api/playlists/77", null]);
  });

  it("a request that does not arrive waits, and everything after it", async () => {
    const { result } = app();
    answers["PUT /api/likes/9"] = () => Promise.reject(new TypeError("network"));
    await act(async () => {
      await result.current.submit({ type: "like", track: fakeTrack(9), liked: true });
      await result.current.submit({ type: "add", playlist_id: 5, track: fakeTrack(9) });
    });
    await waitFor(() => expect(sent.length).toBeGreaterThan(1));
    expect(useWaiting.getState().waiting.map((change) => change.type)).toEqual(["like", "add"]);
    expect(sent.every(([request]) => request === "PUT /api/likes/9")).toBe(true);
  });

  it("what the server refuses later is left out, and the user hears of it", async () => {
    setOnline(false);
    const { result } = app();
    await act(async () => {
      await result.current.submit({ type: "like", track: fakeTrack(8), liked: false });
      await result.current.submit({ type: "add", playlist_id: 5, track: fakeTrack(9) });
      await result.current.submit({ type: "like", track: fakeTrack(9), liked: true });
    });
    const gone = (code: string, status: number) => () => Response.json({ error: { code, message: "" } }, { status });
    answers["DELETE /api/likes/8"] = gone("track_not_found", 404);
    answers["POST /api/playlists/5/tracks"] = gone("forbidden", 403);
    const show = vi.spyOn(useToast.getState(), "show");
    setOnline(true);
    await allSent();
    expect(sent.at(-1)).toEqual(["PUT /api/likes/9", null]);
    // The first one is gone anyway, as it should be.
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(show.mock.calls[0]![0]).toMatch(/^A change/);
  });

  it("a refusal at once is an error as always", async () => {
    const { result } = app();
    answers["POST /api/playlists/5/tracks"] = () => Response.json({ error: { code: "forbidden" } }, { status: 403 });
    await expect(result.current.submit({ type: "add", playlist_id: 5, track: fakeTrack(9) })).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(useWaiting.getState().waiting).toEqual([]);
  });
});
