import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { useConnection } from "../lib/connection";
import { useSortChoices } from "../lib/sortChoice";
import type { Playlist, Track } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";
import { PlaylistCard } from "./PlaylistCard";

function playlist(overrides: Partial<Playlist> = {}): Playlist {
  return {
    id: 1,
    name: "Mix",
    description: "",
    visibility: "private",
    owner: { id: 1, username: "ada" },
    track_count: 2,
    duration_s: 0,
    cover_youtube_ids: [],
    has_custom_cover: false,
    followed: false,
    is_owner: true,
    can_add: true,
    can_reorder: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function entry(id: number, title: string) {
  const track = { id, youtube_id: `vid0000000${id}`, title, artist: { id: 1, name: "A" }, status: "ready" } as Track;
  return { track, position: id, added_by: null, added_at: "2026-01-01T00:00:00Z", can_remove: true };
}

const detail = () => ({ ...playlist(), entries: [entry(1, "Beta"), entry(2, "Alpha")] });
const queue = () => usePlayer.getState().queue.map((track) => track.id);

function open(overrides: Partial<Playlist> = {}) {
  renderWithProviders(<PlaylistCard playlist={playlist(overrides)} />);
  fireEvent.contextMenu(screen.getByRole("link", { name: /Mix/ }), { clientX: 30, clientY: 40 });
}

const labels = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
const choose = (name: string) => fireEvent.click(screen.getByRole("menuitem", { name }));

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  useConnection.setState({ online: true });
  useSortChoices.setState({ choices: {} });
  resetPlayer();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("right-click menu of a playlist", () => {
  it("offers owners and others what they may do", () => {
    open();
    expect(labels()).toEqual(["Play", "Add to queue", "Edit", "Share", "Fork playlist", "Merge playlists", "Delete"]);
    cleanup();
    open({ is_owner: false, followed: true });
    expect(labels()).toEqual(["Play", "Add to queue", "Unfollow", "Fork playlist", "Merge playlists"]);
  });

  it("plays the playlist in the order its page shows", async () => {
    useSortChoices.setState({ choices: { "playlist:1": "title asc" } });
    mockFetch({ "GET /api/playlists/1": detail });
    open();
    choose("Play");
    await waitFor(() => expect(queue()).toEqual([2, 1]));
    expect(usePlayer.getState().context).toEqual({ type: "playlist", id: 1 });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("queues the playlist behind what plays", async () => {
    mockFetch({ "GET /api/playlists/1": detail });
    usePlayer.getState().playContext([entry(9, "Now").track], 0, { type: "tracks", id: null });
    open();
    choose("Add to queue");
    await waitFor(() => expect(queue()).toEqual([9, 1, 2]));
  });

  it("asks before it deletes", async () => {
    const deleted = vi.fn(() => null);
    mockFetch({ "DELETE /api/playlists/1": deleted });
    open();
    choose("Delete");
    expect(deleted).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleted).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not open again from a click inside its dialog", () => {
    open();
    choose("Edit");
    fireEvent.contextMenu(screen.getByRole("dialog"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("plays and changes own playlists without a connection", () => {
    useConnection.setState({ online: false });
    open();
    const enabled = screen.getAllByRole<HTMLButtonElement>("menuitem").filter((item) => !item.disabled);
    expect(enabled.map((item) => item.textContent)).toEqual([
      "Play",
      "Add to queue",
      "Edit",
      "Share",
      "Delete",
    ]);
  });
});
