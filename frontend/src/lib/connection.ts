/**
 * Whether the server can be used: it was not reached, or the user switched the offline mode on. In the offline mode
 * nothing asks the server any more, not even the probe. Uses fetch directly, not `api`.
 */
import { useEffect } from "react";
import { create } from "zustand";

export const PROBE_TIMEOUT_MS = 5000;
export const PROBE_INTERVAL_MS = 5000;

/** Belongs to the device, like its downloads. */
export const OFFLINE_MODE_KEY = "bs.offline-mode";

export interface ConnectionState {
  /** False in the offline mode as well, so most of the app only has to look at this. */
  online: boolean;
  /** The user wants this device to use no network. */
  offlineMode: boolean;
}

function readOfflineMode(): boolean {
  try {
    return localStorage.getItem(OFFLINE_MODE_KEY) === "1";
  } catch {
    return false;
  }
}

export const useConnection = create<ConnectionState>()(() => {
  const offlineMode = readOfflineMode();
  return { online: !offlineMode, offlineMode };
});

/** What a probe or an answer says about the server; the offline mode does not care. */
export function setReachable(online: boolean): void {
  if (!useConnection.getState().offlineMode) useConnection.setState({ online });
}

/** Only `offline/mode.ts` calls this: other parts have to stop first. */
export function setOfflineMode(on: boolean): void {
  try {
    if (on) localStorage.setItem(OFFLINE_MODE_KEY, "1");
    else localStorage.removeItem(OFFLINE_MODE_KEY);
  } catch {
    // storage unavailable: only until the page closes
  }
  if (on) {
    useConnection.setState({ offlineMode: true, online: false });
    return;
  }
  useConnection.setState({ offlineMode: false });
  void checkConnection();
}

let inFlight: Promise<boolean> | null = null;

async function runProbe(): Promise<boolean> {
  const controller = new AbortController();
  const probe = (async () => {
    try {
      const response = await fetch("/api/health", {
        cache: "no-store",
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    }
  })();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(false);
    }, PROBE_TIMEOUT_MS);
  });
  const online = await Promise.race([probe, timeout]);
  if (timer !== null) clearTimeout(timer);
  setReachable(online);
  return useConnection.getState().online;
}

export function checkConnection(): Promise<boolean> {
  if (useConnection.getState().offlineMode) return Promise.resolve(false);
  if (inFlight) return inFlight;
  const promise = runProbe();
  inFlight = promise;
  void promise.then(() => {
    if (inFlight === promise) inFlight = null;
  });
  return promise;
}

export function useConnectionMonitor(): void {
  useEffect(() => {
    function onOffline() {
      setReachable(false);
    }
    function onOnline() {
      void checkConnection();
    }
    function onVisibilityChange() {
      if (document.visibilityState === "visible") void checkConnection();
    }
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const lost = useConnection((state) => !state.online && !state.offlineMode);
  useEffect(() => {
    if (!lost) return;
    const timer = setInterval(() => void checkConnection(), PROBE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [lost]);
}
