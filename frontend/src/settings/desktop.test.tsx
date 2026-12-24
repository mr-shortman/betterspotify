import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopShell } from "../desktop/shell";
import { useLocale } from "../i18n";
import { renderWithProviders } from "../test/render";
import { DesktopSection } from "./DesktopSection";

function show(shell: Partial<DesktopShell>) {
  window.homejamDesktop = {
    getAutostart: () => Promise.resolve(false),
    setAutostart: (enabled) => Promise.resolve(enabled),
    changeServer: vi.fn(),
    setState: vi.fn(),
    onCommand: () => () => undefined,
    ...shell,
  };
  renderWithProviders(<DesktopSection />);
}

beforeEach(() => useLocale.setState({ locale: "en" }));
afterEach(() => {
  cleanup();
  delete window.homejamDesktop;
});

describe("DesktopSection", () => {
  it("restarts with a version that is ready", async () => {
    const restart = vi.fn();
    show({ getVersion: () => Promise.resolve({ installed: "0.2.0", ready: "0.2.1" }), restart });
    expect(await screen.findByText("Version 0.2.0")).toBeTruthy();
    expect(screen.getByText(/^Version 0\.2\.1 is ready/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(restart).toHaveBeenCalledOnce();
  });

  it("only names the version while it is the newest", async () => {
    show({ getVersion: () => Promise.resolve({ installed: "0.2.0", ready: null }) });
    expect(await screen.findByText("Version 0.2.0")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("works in older shells, which do not know their version", () => {
    show({});
    expect(screen.getByText("Start when you log in")).toBeTruthy();
    expect(screen.queryByText(/^Version/)).toBeNull();
  });
});
