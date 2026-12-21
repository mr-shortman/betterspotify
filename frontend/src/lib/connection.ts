/** Server reachability state and probe (SPEC §5 "Connection loss", §6.1). Uses fetch directly, not `api`. */
import { useEffect } from "react";
import { create } from "zustand";

export const PROBE_TIMEOUT_MS = 5000;
export const PROBE_INTERVAL_MS = 5000;

export const useConnection = create<{ online: boolean }>()(() => ({ online: true }));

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
  useConnection.setState({ online });
  return online;
}

export function checkConnection(): Promise<boolean> {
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
      useConnection.setState({ online: false });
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

  const online = useConnection((state) => state.online);
  useEffect(() => {
    if (online) return;
    const timer = setInterval(() => void checkConnection(), PROBE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [online]);
}
