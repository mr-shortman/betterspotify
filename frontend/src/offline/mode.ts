/**
 * The offline mode: a switch per device, after which it uses no network at all and plays its downloads. The state is in
 * `lib/connection.ts`; there `online` is false as well, so everything that knows what to do without a connection
 * does it. `lib/api.ts`, the probe, the event stream, the player and the downloads stop there; the service worker
 * (`pwaCaching.ts`) and the Android app load things on their own and are told here.
 */
import { useEffect } from "react";
import { useUploader } from "../import/uploader";
import { OFFLINE_MODE_KEY, setOfflineMode, useConnection } from "../lib/connection";
import { nativeApp } from "../native/app";
import { partyOf, partySync, useParty } from "../party/sync";
import { playerSync } from "../player/session";
import { stopDownloads } from "./sync";

/** Its existence tells the service worker. `pwaCaching.ts` repeats the name: its functions cannot import anything. */
export const MODE_CACHE = "bs-offline-mode";

/** Without an answer the switch must not hang. */
const FAREWELL_MS = 2000;

/** The app plays and downloads by itself, so an old one would go on using the network. */
export function offlineModeSupported(): boolean {
  return nativeApp === null || (nativeApp.config.features ?? []).includes("offline_mode");
}

async function tellServiceWorker(on: boolean): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    if (on) await caches.open(MODE_CACHE);
    else await caches.delete(MODE_CACHE);
  } catch {
    // Without a cache there is no service worker that answers from one.
  }
}

/** The last requests: other devices see at once that this one is gone. */
async function sayGoodbye(): Promise<void> {
  if (partyOf(useParty.getState()) !== null) await partySync.leave().catch(() => {});
  await playerSync.part();
}

let switching: Promise<void> = Promise.resolve();

async function run(on: boolean): Promise<void> {
  if (useConnection.getState().offlineMode === on) return;
  if (!on) {
    await tellServiceWorker(false);
    setOfflineMode(false);
    return;
  }
  if (useConnection.getState().online) {
    await Promise.race([sayGoodbye(), new Promise((resolve) => setTimeout(resolve, FAREWELL_MS))]);
  }
  await tellServiceWorker(true);
  partySync.drop();
  setOfflineMode(true);
  stopDownloads();
  useUploader.getState().interrupt();
}

export function switchOfflineMode(on: boolean): Promise<void> {
  switching = switching.then(() => run(on));
  return switching;
}

export function useOfflineMode(userId: number | null): void {
  const on = useConnection((state) => state.offlineMode);

  useEffect(() => {
    // After a cleared cache or a crash in between the page is right.
    void tellServiceWorker(on);
  }, [on]);

  useEffect(() => {
    // Another tab of this browser: the switch belongs to the device.
    function onStorage(event: StorageEvent) {
      if (event.key === OFFLINE_MODE_KEY) void switchOfflineMode(event.newValue === "1");
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (userId !== null) nativeApp?.send({ type: "offline_mode", on, userId });
  }, [on, userId]);
}

/** Pages for somebody who is not logged in are useless without the server. */
export function useNoOfflineMode(): void {
  useEffect(() => {
    void switchOfflineMode(false);
  }, []);
}
