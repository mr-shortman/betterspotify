import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Radio, RadioEntry, Track } from "../lib/types";
import { currentTrack, resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";
import { ToastViewport, useToast } from "../ui/Toast";
import { RadioPage } from "./RadioPage";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 100 + id, name: `Artist ${id}` },
    album: null,
    year: null,
    duration_s: 200,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "2026-12-23T00:00:00Z",
    liked: false,
    can_delete: false,
    can_make_private: false,
    ...overrides,
  };
}

function entry(id: number, overrides: Partial<RadioEntry> = {}): RadioEntry {
  return {
    youtube_id: `vid0000000${id}`,
    title: `Song ${id}`,
    artists: [`Artist ${id}`, "Guest"],
    duration_s: 200,
    thumbnail_url: null,
    state: "waiting",
    new: true,
    result: null,
    track: null,
    ...overrides,
  };
}

const temporary = track(2, { temporary: true, private: true });

function radio(overrides: Partial<Radio> = {}): Radio {
  return {
    seed_track_id: 1,
    title: "Song 1",
    artist: "Artist 1",
    starting: false,
    notice: null,
    entries: [
      entry(2, { state: "ready", track: temporary }),
      entry(3, { state: "ready", new: false, track: track(3) }),
      entry(4, { state: "loading" }),
      entry(5),
    ],
    hidden: false,
    seed: track(1),
    ...overrides,
  };
}

function show(value: Radio | null, more: Parameters<typeof mockFetch>[0] = {}) {
  mockFetch({ "GET /api/radio": () => value, "GET /api/auth/me": () => ({ id: 1, show_radios: true }), ...more });
  return renderWithProviders(
    <>
      <RadioPage />
      <ToastViewport />
    </>,
  );
}

describe("RadioPage", () => {
  beforeEach(() => {
    useLocale.setState({ locale: "en" });
    resetPlayer();
  });
  afterEach(() => {
    cleanup();
    useToast.setState({ messages: [] });
    vi.unstubAllGlobals();
  });

  it("explains how to start one", async () => {
    show(null);
    expect(await screen.findByText(/No radio yet/)).toBeTruthy();
  });

  it("shows which songs are new, loading and waiting", async () => {
    show(radio());
    const [first, ...rows] = await screen.findAllByRole("listitem");
    expect(within(first!).getByText("Song 1")).toBeTruthy();
    expect(within(first!).queryByText("New")).toBeNull();
    expect(rows.map((row) => within(row).queryByText("New") !== null)).toEqual([true, false, true, true]);
    expect(rows.map((row) => within(row).queryByRole("status") !== null)).toEqual([false, false, true, false]);
    expect(within(rows[2]!).getByText("Artist 4, Guest")).toBeTruthy();
    expect(within(rows[3]!).queryByRole("button")).toBeNull();
  });

  it.each([
    ["youtube_blocked", /limiting the server/],
    ["no_match", /does not have this song/],
  ] as const)("says what is wrong: %s", async (notice, text) => {
    show(radio({ notice, entries: [] }));
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it("keeps a song with one tap", async () => {
    let kept = false;
    show(radio(), {
      "GET /api/radio": () =>
        kept ? radio({ entries: [entry(2, { state: "ready", track: { ...temporary, temporary: false } })] }) : radio(),
      "POST /api/tracks/2/keep": () => {
        kept = true;
        return { ...temporary, temporary: false };
      },
    });
    act(() => usePlayer.setState({ queue: [temporary], index: 0 }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep" }));
    expect(await screen.findByText("Kept")).toBeTruthy();
    expect(screen.getByText("“Song 2” stays in your library")).toBeTruthy();
    expect(currentTrack(usePlayer.getState())?.temporary).toBe(false);
  });

  it("goes on with a radio that does not play any more", async () => {
    show(radio({ entries: [entry(2, { state: "ready", track: temporary, result: "heard" }), ...radio().entries.slice(1)] }));
    fireEvent.click(await screen.findByRole("button", { name: "Play" }));
    const state = usePlayer.getState();
    expect(state.queue.map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(currentTrack(state)?.id).toBe(3);
    expect(state.context).toEqual({ type: "radio", id: 1 });
  });

  it("always begins with the song it is named after", async () => {
    show(radio());
    fireEvent.click(await screen.findByRole("button", { name: "Play" }));
    expect(usePlayer.getState().queue.map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(currentTrack(usePlayer.getState())?.id).toBe(1);
  });

  it("begins again when everything was heard", async () => {
    show(radio({ entries: [entry(2, { state: "ready", track: temporary, result: "heard" }), entry(4)] }));
    fireEvent.click(await screen.findByRole("button", { name: "Play" }));
    // The server adds new songs behind it.
    expect(usePlayer.getState().queue.map(({ id }) => id)).toEqual([1]);
  });

  it("leaves songs the server has not handed over to the server, except the chosen one", async () => {
    const waiting = [6, 7].map((id) => entry(id, { new: false, track: track(id) }));
    show(radio({ entries: [entry(2, { state: "ready", track: temporary }), ...waiting] }));
    fireEvent.click(await screen.findByRole("button", { name: "Play Song 7" }));
    expect(usePlayer.getState().queue.map(({ id }) => id)).toEqual([1, 2, 7]);
    expect(currentTrack(usePlayer.getState())?.id).toBe(7);
  });

  it("is hidden from the playlists and shown again", async () => {
    let hidden = false;
    show(radio(), {
      "GET /api/radio": () => radio({ hidden }),
      "PATCH /api/radios/1": (init) => {
        hidden = (JSON.parse(String(init?.body)) as { hidden: boolean }).hidden;
        return radio({ hidden });
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Hide from playlists" }));
    fireEvent.click(await screen.findByRole("button", { name: "Show in playlists" }));
    expect(await screen.findByRole("button", { name: "Hide from playlists" })).toBeTruthy();
  });

  it("jumps within the queue while it plays", async () => {
    show(radio());
    act(() =>
      usePlayer.setState({
        queue: [track(1), track(9, { title: "Queued" }), temporary],
        index: 0,
        isPlaying: true,
        context: { type: "radio", id: 1 },
      }),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Play Song 2" }));
    expect(currentTrack(usePlayer.getState())?.id).toBe(2);
    expect(usePlayer.getState().queue).toHaveLength(3);
  });
});
