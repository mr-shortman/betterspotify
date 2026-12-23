import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { defaultDeviceName, deviceId, deviceType, registrationQuery, useDeviceName } from "../lib/device";
import type { Bridge, Device, Output } from "../lib/types";
import { clientTarget } from "../test/fakePlayerServer";
import { mockFetch, renderWithProviders } from "../test/render";
import { composeFile, DevicesSection } from "./DevicesSection";

function output(id: number, overrides: Partial<Output> = {}): Output {
  return {
    id,
    bridge: { id: 1, name: "Home" },
    kind: "sonos",
    name: `Speaker ${id}`,
    model: null,
    is_group: false,
    online: true,
    added: false,
    ...overrides,
  };
}

function bridge(overrides: Partial<Bridge> = {}): Bridge {
  return {
    id: 1,
    name: "Home",
    shared: true,
    online: true,
    last_seen_at: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const noContent = () => new Response(null, { status: 204 });

beforeEach(() => {
  localStorage.clear();
  useLocale.setState({ locale: "en" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useDeviceName.getState().setName("");
});

describe("DevicesSection", () => {
  it("renames this device and restores the default for an empty name", async () => {
    mockFetch({ "GET /api/outputs": () => [], "GET /api/bridges": () => [] });
    renderWithProviders(<DevicesSection />);
    const input = screen.getByLabelText("Name of this device") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  Desk " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(useDeviceName.getState().name).toBe("Desk");
    expect(registrationQuery(useDeviceName.getState().name, 0.5)).toContain("name=Desk");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(useDeviceName.getState().name).toBe(defaultDeviceName());
    expect(await screen.findByText("No speakers found. A bridge in your home network finds them.")).toBeTruthy();
  });

  it("lists speakers by bridge and adds and removes them", async () => {
    const calls: string[] = [];
    mockFetch({
      "GET /api/bridges": () => [],
      "GET /api/outputs": () => [
        output(1, { name: "Kitchen" }),
        output(2, { name: "Stereo", kind: "local", added: true, bridge: { id: 2, name: "Flat" }, online: false }),
      ],
      "PUT /api/outputs/1/added": () => (calls.push("add 1"), noContent()),
      "DELETE /api/outputs/2/added": () => (calls.push("remove 2"), noContent()),
    });
    renderWithProviders(<DevicesSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Add Kitchen" }));
    await waitFor(() => expect(calls).toEqual(["add 1"]));
    expect(screen.getByText("Flat")).toBeTruthy();
    expect(screen.getByText("Local output · Not reachable")).toBeTruthy();
    const remove = screen.getByRole("button", { name: "Remove Stereo" }) as HTMLButtonElement;
    await waitFor(() => expect(remove.disabled).toBe(false));
    fireEvent.click(remove);
    await waitFor(() => expect(calls).toEqual(["add 1", "remove 2"]));
  });

  it("lists the own devices and removes one that is offline", async () => {
    let removed = false;
    const known = (id: string, overrides: Partial<Device>): Device => ({
      ...clientTarget(id, { name: id }),
      online: true,
      active: false,
      is_group: false,
      party: true, last_seen_at: null,
      ...overrides,
    });
    mockFetch({
      "GET /api/outputs": () => [],
      "GET /api/bridges": () => [],
      "GET /api/devices": () => [
        known("Here", { device_id: deviceId }),
        known("Tablet", {}),
        ...(removed ? [] : [known("Old phone", { online: false, last_seen_at: new Date(Date.now() - 3 * 86_400_000).toISOString() })]),
        known("Kitchen", { kind: "output" }),
      ],
      "DELETE /api/devices/Old%20phone": () => ((removed = true), noContent()),
    });
    renderWithProviders(<DevicesSection />);
    expect(await screen.findByText("Last online 3 days ago")).toBeTruthy();
    expect(screen.getByText("This device")).toBeTruthy();
    expect(screen.queryByText("Kitchen")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Tablet" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove Old phone" }));
    await waitFor(() => expect(screen.queryByText("Old phone")).toBeNull());
  });

  it("adds a bridge and shows the token with the compose file once", async () => {
    mockFetch({
      "GET /api/outputs": () => [],
      "GET /api/bridges": () => [],
      "POST /api/bridges": () => ({ ...bridge({ online: false }), token: "bb_secret" }),
    });
    renderWithProviders(<DevicesSection />);
    fireEvent.click(screen.getByRole("button", { name: "Add bridge" }));
    const token = (await screen.findByLabelText("Token")) as HTMLInputElement;
    expect(token.value).toBe("bb_secret");
    const compose = screen.getByLabelText("compose.bridge.yaml") as HTMLTextAreaElement;
    expect(compose.value).toBe(composeFile(window.location.origin, "bb_secret"));
    expect(compose.value).toContain("network_mode: host");
  });

  it("renames, unshares and deletes a bridge", async () => {
    const patches: unknown[] = [];
    let deleted = false;
    mockFetch({
      "GET /api/outputs": () => [],
      "GET /api/bridges": () => (deleted ? [] : [bridge()]),
      "PATCH /api/bridges/1": (init) => (patches.push(JSON.parse(String(init?.body))), bridge()),
      "DELETE /api/bridges/1": () => ((deleted = true), noContent()),
    });
    renderWithProviders(<DevicesSection />);
    expect(await screen.findByText("Online")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Other users may add these speakers"));
    await waitFor(() => expect(patches).toEqual([{ shared: false }]));

    fireEvent.click(screen.getByRole("button", { name: "Rename Home" }));
    const rename = screen.getByRole("dialog", { name: "Rename bridge" });
    fireEvent.change(within(rename).getByLabelText("Bridge name"), { target: { value: "Flat" } });
    fireEvent.click(within(rename).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches).toEqual([{ shared: false }, { name: "Flat" }]));

    fireEvent.click(screen.getByRole("button", { name: "Delete Home" }));
    const confirm = screen.getByRole("dialog", { name: "Delete bridge" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("Online")).toBeNull());
  });
});

describe("device identity", () => {
  const nav = (userAgent: string, platform = "", maxTouchPoints = 0) =>
    ({ userAgent, platform, maxTouchPoints }) as Navigator;
  const iphone = nav("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Mobile Safari/604.1");
  const ipad = nav("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.1 Safari/605.1.15", "MacIntel", 5);
  const linux = nav("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36");
  const android = nav("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/143.0.0.0 Mobile Safari/537.36");

  it("names and classifies browsers", () => {
    expect([iphone, ipad, linux, android].map(defaultDeviceName)).toEqual([
      "iPhone",
      "iPad",
      "Chrome on Linux",
      "Chrome on Android",
    ]);
    expect([iphone, ipad, linux, android].map(deviceType)).toEqual(["phone", "tablet", "desktop", "phone"]);
  });
});
