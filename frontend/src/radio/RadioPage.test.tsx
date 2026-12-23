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
    ...overrides,
  };
}

function show(value: Radio | null, more: Parameters<typeof mockFetch>[0] = {}) {
  mockFetch({ "GET /api/radio": () => value, "GET /api/tracks/1": () => track(1), ...more });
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
    const rows = await screen.findAllByRole("listitem");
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
    await screen.findByRole("link", { name: "Artist 1" });
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    const state = usePlayer.getState();
    expect(state.queue.map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(currentTrack(state)?.id).toBe(3);
    expect(state.context).toEqual({ type: "radio", id: 1 });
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
