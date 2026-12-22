/** Identity of this page and this browser as a playback device (SPEC §5.2). */
import { create } from "zustand";
import { defineMessages, translator, useLocale } from "../i18n";
import { describeUserAgent } from "../settings/userAgent";
import { isIos } from "./platform";
import type { DeviceType } from "./types";

const DEVICE_ID_KEY = "bs.device.id";
const DEVICE_NAME_KEY = "bs.device.name";
const DEVICE_VOLUME_KEY = "bs.device.volume";
export const MAX_DEVICE_NAME = 50;

const messages = defineMessages({
  en: { name: "{browser} on {os}", unknown: "Web browser" },
  de: { name: "{browser} auf {os}", unknown: "Webbrowser" },
});

/** `crypto.randomUUID` only exists on secure origins; this also works on plain http in the LAN. */
function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // storage unavailable: keep in memory only
  }
}

/** One per page load, kept in memory. */
export const clientId = randomId();

function loadDeviceId(): string {
  const stored = read(DEVICE_ID_KEY);
  if (stored) return stored;
  const created = randomId();
  write(DEVICE_ID_KEY, created);
  return created;
}

/** One per browser or installed PWA. */
export const deviceId = loadDeviceId();

export function deviceType(nav: Navigator = navigator): DeviceType {
  const ua = nav.userAgent;
  if (/iPhone|iPod/.test(ua)) return "phone";
  if (isIos(nav)) return "tablet";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "phone" : "tablet";
  return "desktop";
}

export function defaultDeviceName(nav: Navigator = navigator): string {
  if (isIos(nav)) return deviceType(nav) === "phone" ? "iPhone" : "iPad";
  const t = translator(messages, useLocale.getState().locale);
  const info = describeUserAgent(nav.userAgent);
  return info ? t("name", { browser: info.browser, os: info.os }) : t("unknown");
}

/** iOS does not let web apps set the volume. */
export function supportsVolume(): boolean {
  return !isIos();
}

/** The volume belongs to the device, not to the session. */
export function readDeviceVolume(): number | null {
  const stored = read(DEVICE_VOLUME_KEY);
  const volume = stored === null ? NaN : Number(stored);
  return volume >= 0 && volume <= 1 ? volume : null;
}

export function writeDeviceVolume(volume: number): void {
  write(DEVICE_VOLUME_KEY, String(volume));
}

interface DeviceNameState {
  name: string;
  /** An empty name restores the default. */
  setName: (name: string) => void;
}

export const useDeviceName = create<DeviceNameState>((set) => ({
  name: read(DEVICE_NAME_KEY) ?? defaultDeviceName(),
  setName: (name) => {
    const trimmed = name.trim().slice(0, MAX_DEVICE_NAME);
    write(DEVICE_NAME_KEY, trimmed || null);
    set({ name: trimmed || defaultDeviceName() });
  },
}));

/** Query string that registers this page with `GET /api/events`. */
export function registrationQuery(name: string, volume: number): string {
  const params = new URLSearchParams({
    client_id: clientId,
    device_id: deviceId,
    name: name.slice(0, MAX_DEVICE_NAME),
    type: deviceType(),
  });
  if (supportsVolume()) params.set("volume", String(volume));
  return `?${params.toString()}`;
}
