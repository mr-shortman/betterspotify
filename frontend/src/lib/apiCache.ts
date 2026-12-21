/** Stored API answers of the service worker (SPEC §5.1, §6.4). */
export async function clearApiCache(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    await caches.delete("bs-api");
  } catch {
    // clearing the cache must never block logout or login
  }
}
