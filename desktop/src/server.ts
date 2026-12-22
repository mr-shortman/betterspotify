/** Finding the server behind what the user typed. */

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 5000;

/** The origins to try, best first; empty when the input is not an address. */
export function candidates(input: string): string[] {
  const text = input.trim();
  if (text === "" || /\s/.test(text)) return [];
  const urls = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? [text] : [`https://${text}`, `http://${text}`];
  return urls.flatMap((url) => {
    try {
      const { protocol, origin } = new URL(url);
      return protocol === "https:" || protocol === "http:" ? [origin] : [];
    } catch {
      return [];
    }
  });
}

/** The origin that really answers (after redirects, e.g. from http to https), null when it is no betterspotify server. */
export async function probe(origin: string, fetch: Fetch): Promise<string | null> {
  try {
    const response = await fetch(`${origin}/api/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { status?: unknown } | null;
    if (body?.status !== "ok") return null;
    return response.url ? new URL(response.url).origin : origin;
  } catch {
    return null;
  }
}

export async function findServer(input: string, fetch: Fetch): Promise<string | "invalid" | "unreachable"> {
  const origins = candidates(input);
  if (origins.length === 0) return "invalid";
  for (const origin of origins) {
    const found = await probe(origin, fetch);
    if (found !== null) return found;
  }
  return "unreachable";
}

export function isFrom(origin: string | null, url: string): boolean {
  try {
    return origin !== null && new URL(url).origin === origin;
  } catch {
    return false;
  }
}
