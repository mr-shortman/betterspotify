import { act, cleanup, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { useInstallPrompt } from "../lib/installPrompt";
import { renderWithProviders } from "../test/render";
import { InstallSection } from "./InstallSection";

function beforeInstallPrompt(prompt: () => Promise<void> = () => Promise.resolve()) {
  return Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt });
}

function resetInstallPrompt() {
  act(() => {
    window.dispatchEvent(new Event("appinstalled"));
  });
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  resetInstallPrompt();
});

afterEach(() => {
  cleanup();
  resetInstallPrompt();
});

describe("useInstallPrompt", () => {
  it("captures beforeinstallprompt and calls prompt() on install()", async () => {
    const prompt = vi.fn(() => Promise.resolve());
    const event = beforeInstallPrompt(prompt);
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.canInstall).toBe(false);

    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(result.current.canInstall).toBe(true);

    await act(async () => {
      await result.current.install();
    });
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("appinstalled clears the prompt so the button hides", () => {
    const { result } = renderHook(() => useInstallPrompt());
    act(() => {
      window.dispatchEvent(beforeInstallPrompt());
    });
    expect(result.current.canInstall).toBe(true);

    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(result.current.canInstall).toBe(false);
  });
});

describe("InstallSection", () => {
  it("shows the install button when a prompt is available and calls prompt()", async () => {
    const prompt = vi.fn(() => Promise.resolve());
    act(() => {
      window.dispatchEvent(beforeInstallPrompt(prompt));
    });
    renderWithProviders(<InstallSection />);

    const button = screen.getByRole("button", { name: "Install app" });
    fireEvent.click(button);
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
  });

  it("shows the iOS instructions when no prompt is available", () => {
    renderWithProviders(<InstallSection />);
    expect(screen.queryByRole("button", { name: "Install app" })).toBeNull();
    expect(screen.getByText(/Add to Home Screen/)).toBeDefined();
  });

  it("shows the texts in German", () => {
    useLocale.setState({ locale: "de" });
    renderWithProviders(<InstallSection />);
    expect(screen.getByRole("heading", { name: "App installieren" })).toBeDefined();
    expect(screen.getByText(/Zum Home-Bildschirm/)).toBeDefined();
  });
});
