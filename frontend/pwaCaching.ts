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
          fetchDidSucceed: async ({ response }) => {
            if ([502, 503, 504].includes(response.status)) throw new Error("server unavailable");
            return response;
          },
        },
      ],
    },
  },
];
