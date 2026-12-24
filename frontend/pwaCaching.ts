import type { VitePWAOptions } from "vite-plugin-pwa";

type RuntimeCaching = NonNullable<NonNullable<VitePWAOptions["workbox"]>["runtimeCaching"]>;

/**
 * In the offline mode the cache answers alone. The page says so by creating this cache (`offline/mode.ts`). The functions
 * here are copied into the service worker as text, so they can use nothing from outside of themselves. That includes what
 * the build puts there for newer syntax: no object spread.
 */
const noNetworkInOfflineMode = {
  requestWillFetch: async ({ request }: { request: Request }) => {
    if (await caches.has("bs-offline-mode")) throw new Error("offline mode");
    return request;
  },
};

/**
 * A download that is not in the cache lies in a folder the user chose (`offline/places.ts`, which owns the database read
 * here). Answers a range by itself: a file can be cut without reading all of it.
 */
export const downloadFolder = {
  cachedResponseWillBeUsed: async ({
    cachedResponse,
    request,
  }: {
    cachedResponse?: Response;
    request: Request;
  }): Promise<Response | undefined> => {
    if (cachedResponse) return cachedResponse;
    const name = decodeURIComponent(new URL(request.url).pathname.split("/").pop() ?? "");
    const places = await new Promise<({ folder: FileSystemDirectoryHandle } | null)[]>((resolve) => {
      const opening = indexedDB.open("bs-offline-places", 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore("places");
      opening.onerror = () => resolve([]);
      opening.onsuccess = () => {
        const database = opening.result;
        const reading = database.transaction("places").objectStore("places").get("list");
        reading.onsuccess = () => resolve(Array.isArray(reading.result) ? reading.result : []);
        reading.onerror = () => resolve([]);
        database.close();
      };
    });
    for (const place of places) {
      if (place === null) continue;
      let file: File;
      try {
        file = await (await place.folder.getFileHandle(name)).getFile();
      } catch {
        // Not in this one, or it cannot be read now.
        continue;
      }
      if (file.size === 0) continue;
      const headers = new Headers({ "Content-Type": "audio/mp4", "Accept-Ranges": "bytes" });
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
      if (!range || (!range[1] && !range[2])) {
        headers.set("Content-Length", String(file.size));
        return new Response(file, { headers });
      }
      const start = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
      if (start > end) {
        headers.set("Content-Range", `bytes */${file.size}`);
        return new Response(null, { status: 416, headers });
      }
      headers.set("Content-Length", String(end + 1 - start));
      headers.set("Content-Range", `bytes ${start}-${end}/${file.size}`);
      return new Response(file.slice(start, end + 1), { status: 206, headers });
    }
    return undefined;
  },
};

export const pwaCaching: RuntimeCaching = [
  {
    urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/offline/audio/"),
    handler: "CacheOnly",
    options: { cacheName: "bs-offline-audio", rangeRequests: true, plugins: [downloadFolder] },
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
