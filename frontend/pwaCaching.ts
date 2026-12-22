import type { VitePWAOptions } from "vite-plugin-pwa";

type RuntimeCaching = NonNullable<NonNullable<VitePWAOptions["workbox"]>["runtimeCaching"]>;

export const pwaCaching: RuntimeCaching = [
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/offline/audio/"),
    handler: "CacheOnly",
    options: { cacheName: "bs-offline-audio", rangeRequests: true },
  },
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/api/covers/"),
    handler: "StaleWhileRevalidate",
    options: { cacheName: "bs-covers", expiration: { maxEntries: 3000 } },
  },
  {
    urlPattern: ({ url, sameOrigin }) =>
      sameOrigin && /^\/api\/(auth\/me|auth\/status|playlists(\/\d+)?|likes)$/.test(url.pathname),
    handler: "NetworkFirst",
    options: {
      cacheName: "bs-api",
      networkTimeoutSeconds: 5,
      expiration: { maxEntries: 200 },
      plugins: [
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
