import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLocale } from "../i18n";
import type { PlayerContext, Track } from "../lib/types";
import { renderWithProviders } from "../test/render";
import { PlayerBar } from "./PlayerBar";
import { resetPlayer, usePlayer } from "./store";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 3, name: `Artist ${id}` },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    can_make_private: false,
    ...overrides,
  };
}

const ctx: PlayerContext = { type: "tracks", id: null };

beforeEach(() => {
  resetPlayer();
  useLocale.setState({ locale: "en" });
});

afterEach(cleanup);

describe("PlayerBar", () => {
  it("shows track info and toggles playback", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    expect(screen.getByText("Song 1")).toBeTruthy();
    const artist = screen.getByRole("link", { name: "Artist 1" });
    expect(artist.getAttribute("href")).toBe("/artists/3");

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(usePlayer.getState().isPlaying).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(usePlayer.getState().isPlaying).toBe(true);
  });

  it("calls next and previous on the store", () => {
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    fireEvent.click(screen.getByRole("button", { name: "Next track" }));
    expect(usePlayer.getState().index).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Previous track" }));
    expect(usePlayer.getState().index).toBe(0);
  });

  it("seeks with the slider value and mutes/unmutes with the previous volume", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.getState().setDuration(200000);
    usePlayer.getState().setVolume(0.6);
    renderWithProviders(<PlayerBar />, { route: "/" });
    const seek = screen.getByRole("slider", { name: "Seek" });
    fireEvent.change(seek, { target: { value: "60000" } });
    expect(usePlayer.getState().seekRequest).toBe(60000);

    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(usePlayer.getState().volume).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(usePlayer.getState().volume).toBe(0.6);
  });

  it("disables controls and shows no track info for an empty queue", () => {
    renderWithProviders(<PlayerBar />, { route: "/" });
    expect(screen.queryByRole("link")).toBeNull();
    expect((screen.getByRole("button", { name: "Play" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("slider", { name: "Seek" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("uses German labels", () => {
    useLocale.setState({ locale: "de" });
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    expect(screen.getByRole("button", { name: "Vorheriger Titel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Nächster Titel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stummschalten" })).toBeTruthy();
  });
});
