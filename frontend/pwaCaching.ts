import type { VitePWAOptions } from "vite-plugin-pwa";

type RuntimeCaching = NonNullable<NonNullable<VitePWAOptions["workbox"]>["runtimeCaching"]>;

/**
 * In the offline mode the cache answers alone. The page says so by creating this cache (`offline/mode.ts`). The functions
 * here are copied into the service worker as text, so they can use nothing from outside of themselves.
 */
const noNetworkInOfflineMode = {
  requestWillFetch: async ({ request }: { request: Request }) => {
    if (await caches.has("bs-offline-mode")) throw new Error("offline mode");
    return request;
  },
};

export const pwaCaching: RuntimeCaching = [
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/offline/audio/"),
    handler: "CacheOnly",
    options: { cacheName: "bs-offline-audio", rangeRequests: true },
  },
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/api\/(covers\/|playlists\/\d+\/cover$)/.test(url.pathname),
    handler: "StaleWhileRevalidate",
    options: {
      cacheName: "bs-covers",
      expiration: { maxEntries: 3000 },
      plugins: [
        noNetworkInOfflineMode,
        {
          // Private covers are saved only with an explicit offline download (offline/files.ts).
          cacheWillUpdate: async ({ response }) =>
            response.status === 200 && !response.headers.get("Cache-Control")?.includes("no-store")
              ? response
              : null,
        },
      ],
    },
  },
  {
    urlPattern: ({ url, sameOrigin }) =>
      sameOrigin && /^\/api\/(auth\/me|auth\/status|home|playlists(\/\d+)?|likes)$/.test(url.pathname),
    handler: "NetworkFirst",
    options: {
      cacheName: "bs-api",
      networkTimeoutSeconds: 5,
      expiration: { maxEntries: 200 },
      plugins: [
        noNetworkInOfflineMode,
        {
          // A request on a dead connection would occupy it for minutes, long after the cache has answered.
          requestWillFetch: async ({ request }) => new Request(request, { signal: AbortSignal.timeout(20_000) }),
          fetchDidSucceed: async ({ response }) => {
            if ([502, 503, 504].includes(response.status)) throw new Error("server unavailable");
            return response;
          },
          // The network was too slow: the app fetches the data again later (lib/cachedAnswers.ts).
          cachedResponseWillBeUsed: async ({ cachedResponse }) => {
            if (!cachedResponse) return cachedResponse;
            const headers = new Headers(cachedResponse.headers);
            headers.set("X-BS-Cached", "1");
            return new Response(cachedResponse.body, {
              status: cachedResponse.status,
              statusText: cachedResponse.statusText,
              headers,
            });
          },
        },
      ],
    },
  },
];
