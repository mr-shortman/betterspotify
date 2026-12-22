/** Stored API answers of the service worker. */
export async function clearApiCache(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    await caches.delete("bs-api");
  } catch {
    // clearing the cache must never block logout or login
  }
}
