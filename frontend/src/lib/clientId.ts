import { nativeApp } from "../native/app";

/** `crypto.randomUUID` only exists on secure origins; this also works on plain http in the LAN. */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** This page (SPEC §5.2): one per page load, kept in memory. In the Android app one per process of the app. */
export const clientId = nativeApp?.config.clientId ?? randomId();
