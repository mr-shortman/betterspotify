/** PWA install prompt (SPEC §6.4): capture Chromium's `beforeinstallprompt` once and expose it as a hook. */
import { useSyncExternalStore } from "react";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const subscribers = new Set<() => void>();

function notify() {
  for (const subscriber of subscribers) subscriber();
}

function setPrompt(next: BeforeInstallPromptEvent | null) {
  if (deferredPrompt === next) return;
  deferredPrompt = next;
  notify();
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    setPrompt(event as BeforeInstallPromptEvent);
  });
  window.addEventListener("appinstalled", () => {
    setPrompt(null);
  });
}

function subscribe(callback: () => void) {
  subscribers.add(callback);
  return () => {
    subscribers.delete(callback);
  };
}

function getSnapshot() {
  return deferredPrompt !== null;
}

async function install() {
  const event = deferredPrompt;
  if (!event) return;
  try {
    await event.prompt();
  } finally {
    if (deferredPrompt === event) setPrompt(null);
  }
}

export function useInstallPrompt(): { canInstall: boolean; install: () => Promise<void> } {
  const canInstall = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { canInstall, install };
}
