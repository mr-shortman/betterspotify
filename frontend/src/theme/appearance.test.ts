import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, cleanup, act } from "@testing-library/react";
import type { Me } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { fakeTrack } from "../test/fakePlayerServer";
import { applyTheme, applyTint, FIXED_COLORS, nearestHue, restoreAppearance, tintFor, useAppearance } from "./appearance";

const root = document.documentElement;
const me = { id: 1, theme: "dark", color: "cover" } as Me;

function stubSystem(light: boolean) {
  const listeners = new Set<() => void>();
  const media = {
    matches: light,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => media);
  return (next: boolean) => {
    media.matches = next;
    listeners.forEach((listener) => listener());
  };
}

beforeEach(() => {
  localStorage.clear();
  resetPlayer();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  root.removeAttribute("style");
  root.classList.remove("light", "dark");
});

describe("appearance", () => {
  it("takes the color of the cover, a fixed color or the fallback", () => {
    const cover = { hue: 12, saturation: 0.4 };
    expect(tintFor("cover", cover)).toEqual({ hue: 12, tint: 0.4 });
    expect(tintFor("cover", null)).toEqual(FIXED_COLORS.ocean);
    expect(tintFor("honey", cover)).toEqual(FIXED_COLORS.honey);
  });

  it("goes the short way around the color wheel", () => {
    expect(nearestHue(350, 10)).toBe(370);
    expect(nearestHue(10, 350)).toBe(-10);
    expect(nearestHue(370, 20)).toBe(380);
    expect(nearestHue(100, 100)).toBe(100);
  });

  it("follows the system until the user chooses", () => {
    const setSystem = stubSystem(true);
    const { rerender } = renderHook((props: Me) => useAppearance(props), { initialProps: { ...me, theme: "system" } });
    expect(root.classList.contains("light")).toBe(true);
    act(() => setSystem(false));
    expect(root.classList.contains("dark")).toBe(true);
    rerender({ ...me, theme: "light" });
    expect(root.classList.contains("light")).toBe(true);
    act(() => setSystem(false));
    expect(root.classList.contains("light")).toBe(true);
  });

  it("changes with the track, but not with a fixed color", () => {
    const red = fakeTrack(1, { cover_color: { hue: 25, saturation: 1 } });
    const gray = fakeTrack(2, { cover_color: { hue: 90, saturation: 0 } });
    const { rerender } = renderHook((props: Me) => useAppearance(props), { initialProps: me });
    act(() => usePlayer.setState({ queue: [red, gray], index: 0 }));
    expect(Number(root.style.getPropertyValue("--hue")) % 360).toBe(25);
    act(() => usePlayer.setState({ index: 1 }));
    expect(root.style.getPropertyValue("--tint")).toBe("0");
    rerender({ ...me, color: "graphite" });
    expect(root.style.getPropertyValue("--tint")).toBe("0.12");
    act(() => usePlayer.setState({ index: 0 }));
    expect(root.style.getPropertyValue("--tint")).toBe("0.12");
  });

  it("starts with the look of the last visit", () => {
    applyTheme("light");
    applyTint({ hue: 300, tint: 0.7 });
    root.removeAttribute("style");
    root.classList.remove("light");
    restoreAppearance();
    expect(root.classList.contains("light")).toBe(true);
    expect(root.style.getPropertyValue("--tint")).toBe("0.7");
  });
});
