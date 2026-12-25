import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { Sidebar } from "../layout/Sidebar";
import { useConnection } from "../lib/connection";
import type { Radio, RadioRef, Track } from "../lib/types";
import { PlaylistsTab } from "../library/PlaylistsTab";
import { currentTrack, resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";

function track(id: number): Track {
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
  };
}

let radios: RadioRef[];
let showRadios: boolean;
let asked: number;

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  resetPlayer();
  radios = [2, 1].map((id) => ({ seed_track_id: id, seed: track(id) }));
  showRadios = true;
  asked = 0;
  mockFetch({
    "GET /api/auth/me": () => ({ id: 1, show_radios: showRadios }),
    "GET /api/playlists": () => [],
    "GET /api/radios": () => {
      asked += 1;
      return radios;
    },
    "GET /api/radios/2": (): Radio => ({
      seed_track_id: 2,
      title: "Song 2",
      artist: "Artist 2",
      starting: false,
      extending: false,
      renewing: false,
      mood: "same",
      has_moods: true,
      unkept: 0,
      notice: null,
      hidden: false,
      seed: track(2),
      entries: [],
    }),
    "PATCH /api/radios/2": () => {
      radios = radios.slice(1);
      return null;
    },
  });
});

afterEach(() => {
  cleanup();
  useConnection.setState({ online: true });
  vi.unstubAllGlobals();
});

describe("radios among the playlists", () => {
  it("are in the sidebar, the last one first, and can be hidden", async () => {
    renderWithProviders(<Sidebar />);
    const links = await screen.findAllByRole("link", { name: /^Radio: / });
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/radio/2", "/radio/1"]);
    fireEvent.contextMenu(links[0]!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Radio: Song 2" })).toBeNull());
    expect(screen.getByRole("link", { name: "Radio: Song 1" })).toBeTruthy();
  });

  it("are played from their menu", async () => {
    renderWithProviders(<Sidebar />);
    fireEvent.contextMenu(await screen.findByRole("link", { name: "Radio: Song 2" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Play" }));
    await waitFor(() => expect(currentTrack(usePlayer.getState())?.id).toBe(2));
    expect(usePlayer.getState().context).toEqual({ type: "radio", id: 2 });
  });

  it("are in the library and found by the filter", async () => {
    renderWithProviders(<PlaylistsTab />);
    expect(await screen.findByText("Radio · Artist 1")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Song 2" } });
    expect(screen.queryByText("Radio · Artist 1")).toBeNull();
    expect(screen.getByText("Radio · Artist 2")).toBeTruthy();
    expect(screen.queryByText("No matches.")).toBeNull();
  });

  it("are not asked for when they are switched off", async () => {
    showRadios = false;
    const { queryClient } = renderWithProviders(<Sidebar />);
    await waitFor(() => expect(queryClient.getQueryData(["me"])).toBeTruthy());
    expect(asked).toBe(0);
  });

  it("need the server", async () => {
    renderWithProviders(<Sidebar />);
    await screen.findByRole("link", { name: "Radio: Song 1" });
    useConnection.setState({ online: false });
    await waitFor(() => expect(screen.queryByRole("link", { name: "Radio: Song 1" })).toBeNull());
  });
});
