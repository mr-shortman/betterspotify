import { act, cleanup, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Track } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { DesktopSection } from "../settings/DesktopSection";
import { renderWithProviders } from "../test/render";
import { useDesktopShell, type DesktopShell } from "./shell";

const track = { id: 1, title: "Song", artist: { id: 1, name: "Ada" }, status: "ready" } as Track;

function fakeShell() {
  let callback: ((command: string) => void) | null = null;
  return {
    getAutostart: vi.fn(async () => false),
    setAutostart: vi.fn(async (enabled: boolean) => enabled),
    changeServer: vi.fn(),
    setState: vi.fn<DesktopShell["setState"]>(),
    onCommand: vi.fn((next: (command: string) => void) => {
      callback = next;
      return () => {
        callback = null;
      };
    }),
    command: (command: string) => act(() => callback?.(command)),
    listening: () => callback !== null,
  };
}

let shell: ReturnType<typeof fakeShell>;

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  resetPlayer();
  shell = fakeShell();
  window.betterspotifyDesktop = shell;
});

afterEach(() => {
  cleanup();
  delete window.betterspotifyDesktop;
});

describe("useDesktopShell", () => {
  it("tells the tray what plays", () => {
    renderHook(() => useDesktopShell());
    expect(shell.setState).toHaveBeenLastCalledWith({ locale: "en", track: null, isPlaying: false });
    act(() => usePlayer.setState({ queue: [track], index: 0, isPlaying: true }));
    expect(shell.setState).toHaveBeenLastCalledWith({
      locale: "en",
      track: { title: "Song", artist: "Ada" },
      isPlaying: true,
    });
  });

  it("does not report every step of the position", () => {
    renderHook(() => useDesktopShell());
    const calls = shell.setState.mock.calls.length;
    act(() => usePlayer.getState().setPosition(5000));
    expect(shell.setState).toHaveBeenCalledTimes(calls);
  });

  it("runs the commands of the tray and stops after logging out", () => {
    const second = { ...track, id: 2 };
    usePlayer.setState({ queue: [track, second], index: 0, isPlaying: false });
    const { unmount } = renderHook(() => useDesktopShell());
    shell.command("toggle");
    expect(usePlayer.getState().isPlaying).toBe(true);
    shell.command("next");
    expect(usePlayer.getState().index).toBe(1);
    shell.command("previous");
    expect(usePlayer.getState().index).toBe(0);
    unmount();
    expect(shell.listening()).toBe(false);
    expect(shell.setState).toHaveBeenLastCalledWith({ locale: "en", track: null, isPlaying: false });
  });

  it("does nothing in a browser", () => {
    delete window.betterspotifyDesktop;
    expect(() => renderHook(() => useDesktopShell())).not.toThrow();
  });
});

describe("DesktopSection", () => {
  it("switches autostart and changes the server", async () => {
    renderWithProviders(<DesktopSection />);
    const autostart = screen.getByRole<HTMLInputElement>("checkbox", { name: /Start when you log in/ });
    await waitFor(() => expect(autostart.disabled).toBe(false));
    fireEvent.click(autostart);
    expect(shell.setAutostart).toHaveBeenCalledWith(true);
    await waitFor(() => expect(autostart.checked).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Change server" }));
    expect(shell.changeServer).toHaveBeenCalled();
  });

  it("is not there in a browser", () => {
    delete window.betterspotifyDesktop;
    const { container } = renderWithProviders(<DesktopSection />);
    expect(container.childElementCount).toBe(0);
  });
});
