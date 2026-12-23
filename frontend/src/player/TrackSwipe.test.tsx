import { act, cleanup, createEvent, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { useConnection } from "../lib/connection";
import { fakeTrack } from "../test/fakePlayerServer";
import { renderWithProviders } from "../test/render";
import { FullscreenPlayer } from "./FullscreenPlayer";
import { MiniPlayer } from "./MiniPlayer";
import { resetPlayer, setPartyActions, usePlayer, type PartyActions } from "./store";

const tracks = [1, 2, 3].map((id) => fakeTrack(id));
const title = (id: number) => tracks[id - 1]!.title;
const index = () => usePlayer.getState().index;

function pointer(type: "pointerDown" | "pointerMove" | "pointerUp", element: Element, x: number, y: number, at: number, kind = "touch") {
  const event = createEvent[type](element, { bubbles: true });
  const fields = { pointerId: 1, pointerType: kind, isPrimary: true, clientX: x, clientY: y, timeStamp: at };
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  fireEvent(element, event);
}

/** Drags from 300/300 by `x`/`y` within `ms`, and lets go. */
function drag(element: Element, x: number, y = 0, ms = 1000, kind = "touch") {
  pointer("pointerDown", element, 300, 300, 0, kind);
  for (let step = 1; step <= 5; step += 1) {
    pointer("pointerMove", element, 300 + (x * step) / 5, 300 + (y * step) / 5, (ms * step) / 5, kind);
  }
  pointer("pointerUp", element, 300 + x, 300 + y, ms, kind);
  fireEvent.click(element);
}

const settle = (ms = 250) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  useLocale.setState({ locale: "en" });
  useConnection.setState({ online: true });
  resetPlayer();
  usePlayer.getState().playContext(tracks, 1, { type: "tracks", id: null });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
});

afterEach(() => {
  cleanup();
  setPartyActions(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("swiping between tracks", () => {
  function mini() {
    const onOpen = vi.fn();
    const { container } = renderWithProviders(<MiniPlayer onOpen={onOpen} />);
    return { onOpen, player: container.firstElementChild as HTMLElement };
  }

  it("goes to the next track to the left and to the one before to the right", () => {
    const { onOpen, player } = mini();
    drag(player, -120);
    settle();
    expect(index()).toBe(2);
    // Also when the track has played for a while: the cover of the one before is what comes in.
    usePlayer.getState().setPosition(60_000);
    drag(player, 120);
    settle();
    expect(index()).toBe(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("shows the neighbors only while it moves", () => {
    const { player } = mini();
    expect(screen.queryByText(title(3))).toBeNull();
    pointer("pointerDown", player, 300, 300, 0);
    pointer("pointerMove", player, 260, 300, 100);
    expect(screen.getByText(title(1))).toBeTruthy();
    expect(screen.getByText(title(3))).toBeTruthy();
    pointer("pointerUp", player, 260, 300, 900);
    settle();
    expect(screen.queryByText(title(3))).toBeNull();
    expect(index()).toBe(1);
  });

  it("changes the track with a short, quick swipe but not with a short, slow one", () => {
    const { player } = mini();
    drag(player, -40);
    settle();
    expect(index()).toBe(1);
    drag(player, -40, 0, 40);
    settle();
    expect(index()).toBe(2);
  });

  it("stays at both ends of the queue", () => {
    const { player } = mini();
    usePlayer.getState().playFromQueue(2);
    drag(player, -150);
    settle();
    expect(index()).toBe(2);
    usePlayer.getState().playFromQueue(0);
    drag(player, 150);
    settle();
    expect(index()).toBe(0);
  });

  it("still opens with a swipe up and a tap, and leaves the mouse alone", () => {
    const { onOpen, player } = mini();
    drag(player, 5, -100);
    expect(onOpen).toHaveBeenCalled();
    onOpen.mockClear();
    drag(player, 0);
    expect(onOpen).toHaveBeenCalledTimes(1);
    drag(player, -150, 0, 1000, "mouse");
    settle();
    expect(index()).toBe(1);
  });

  it("works on the cover of the full-screen player, which still closes downwards", () => {
    const onClose = vi.fn();
    const { container } = renderWithProviders(<FullscreenPlayer open onClose={onClose} />);
    const cover = container.querySelector('[class*="aspect-square"]') as HTMLElement;
    drag(cover, -600, 90);
    settle();
    expect(index()).toBe(2);
    expect(onClose).not.toHaveBeenCalled();
    drag(cover, 10, 150);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("waits for the server in a party, and goes back without an answer", () => {
    const next = vi.fn();
    usePlayer.setState({ role: "party" });
    setPartyActions({ next } as unknown as PartyActions);
    const { player } = mini();
    drag(player, -150);
    settle();
    expect(next).toHaveBeenCalledTimes(1);
    expect(screen.getByText(title(3))).toBeTruthy();
    act(() => usePlayer.setState({ index: 2 }));
    expect(screen.queryByText(title(2))).toBeNull();

    usePlayer.setState({ index: 1 });
    drag(player, -150);
    settle(2000);
    settle();
    expect(screen.queryByText(title(3))).toBeNull();
    expect(index()).toBe(1);
  });
});
