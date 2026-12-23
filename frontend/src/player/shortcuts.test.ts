import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PlayerContext, Track } from "../lib/types";
import { shortcutAction, useKeyboardShortcuts } from "./shortcuts";
import { resetPlayer, usePlayer } from "./store";

function track(id: number): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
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
  };
}

const ctx: PlayerContext = { type: "tracks", id: null };
const base = {
  key: " ",
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  targetIsEditable: false,
};

function wrapper({ children }: { children: ReactNode }) {
  return createElement(MemoryRouter, null, children);
}

beforeEach(() => {
  resetPlayer();
});

afterEach(() => {
  cleanup();
});

describe("shortcutAction", () => {
  it("maps the shortcut table", () => {
    expect(shortcutAction({ ...base, key: " " })).toBe("toggle");
    expect(shortcutAction({ ...base, key: "ArrowLeft" })).toBe("back10");
    expect(shortcutAction({ ...base, key: "ArrowRight" })).toBe("forward10");
    expect(shortcutAction({ ...base, key: "ArrowRight", shiftKey: true })).toBe("next");
    expect(shortcutAction({ ...base, key: "ArrowLeft", shiftKey: true })).toBe("previous");
    expect(shortcutAction({ ...base, key: "/" })).toBe("search");
    expect(shortcutAction({ ...base, key: " ", targetIsEditable: true })).toBeNull();
    expect(shortcutAction({ ...base, key: "ArrowLeft", ctrlKey: true })).toBeNull();
    expect(shortcutAction({ ...base, key: "a" })).toBeNull();
  });
});

describe("useKeyboardShortcuts", () => {
  it("toggles playback, clamps seeks and ignores editable targets", () => {
    renderHook(() => useKeyboardShortcuts(), { wrapper });
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.setState({ positionMs: 95000, durationMs: 100000 });

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    });
    expect(usePlayer.getState().seekRequest).toBe(100000);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    });
    expect(usePlayer.getState().isPlaying).toBe(false);

    const input = document.createElement("input");
    document.body.appendChild(input);
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(usePlayer.getState().isPlaying).toBe(false);
    input.remove();
  });
});
