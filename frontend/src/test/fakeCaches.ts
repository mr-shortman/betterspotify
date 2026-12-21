/** In-memory Cache Storage for jsdom tests (SPEC §5.1). */
import { vi } from "vitest";

type RequestLike = RequestInfo | URL;

function absoluteUrl(input: RequestLike): string {
  const raw =
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return new URL(raw, globalThis.location?.href ?? "http://localhost/").href;
}

export interface FakeCache {
  put: (request: RequestLike, response: Response) => Promise<void>;
  match: (request: RequestLike) => Promise<Response | undefined>;
  delete: (request: RequestLike) => Promise<boolean>;
  keys: () => Promise<Request[]>;
}

export interface FakeCaches {
  open: (name: string) => Promise<FakeCache>;
  delete: (name: string) => Promise<boolean>;
  has: (name: string) => Promise<boolean>;
  keys: () => Promise<string[]>;
}

function createCache(): FakeCache {
  const entries = new Map<string, Response>();
  return {
    async put(request, response) {
      entries.set(absoluteUrl(request), response.clone());
    },
    async match(request) {
      const stored = entries.get(absoluteUrl(request));
      return stored ? stored.clone() : undefined;
    },
    async delete(request) {
      return entries.delete(absoluteUrl(request));
    },
    async keys() {
      return [...entries.keys()].map((url) => ({ url }) as Request);
    },
  };
}

export function createFakeCaches(): FakeCaches {
  const caches = new Map<string, FakeCache>();
  return {
    async open(name) {
      let cache = caches.get(name);
      if (!cache) {
        cache = createCache();
        caches.set(name, cache);
      }
      return cache;
    },
    async delete(name) {
      return caches.delete(name);
    },
    async has(name) {
      return caches.has(name);
    },
    async keys() {
      return [...caches.keys()];
    },
  };
}

export function installFakeCaches(): FakeCaches {
  const fake = createFakeCaches();
  vi.stubGlobal("caches", fake);
  Object.defineProperty(globalThis.navigator, "serviceWorker", {
    configurable: true,
    value: {},
  });
  return fake;
}
