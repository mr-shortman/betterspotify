/** Readable browser and OS names from a user agent string for the list of sessions. No parsing library: a few regexes. */

export interface UserAgentInfo {
  browser: string;
  os: string;
}

// Order matters: the desktop app, the Android app (in the agent of its WebView) and Edge UAs also contain "Chrome", Android UAs
// also contain "Linux", iPadOS UAs also contain "Mac OS X". The first match wins.
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/ Electron\/|betterspotify-android\//, "betterspotify"],
  [/Edg\/|Edge\//i, "Edge"],
  [/Firefox|FxiOS/i, "Firefox"],
  [/Chrome|CriOS/i, "Chrome"],
  [/Safari/i, "Safari"],
];

const OPERATING_SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/Windows/i, "Windows"],
  [/Android/i, "Android"],
  [/iPhone/i, "iPhone"],
  [/iPad/i, "iPad"],
  [/Mac OS X|Macintosh/i, "macOS"],
  [/Linux|X11/i, "Linux"],
];

function match(patterns: ReadonlyArray<[RegExp, string]>, ua: string): string | null {
  for (const [pattern, name] of patterns) {
    if (pattern.test(ua)) return name;
  }
  return null;
}

/** The device name a native app gave at its login. */
export function appDeviceName(ua: string | null): string | null {
  return /^betterspotify app \((.*)\)$/.exec(ua ?? "")?.[1] ?? null;
}

/** `{ browser, os }` for a recognizable user agent, `null` for `null` or an unknown agent. */
export function describeUserAgent(ua: string | null): UserAgentInfo | null {
  if (ua === null) return null;
  const browser = match(BROWSERS, ua);
  const os = match(OPERATING_SYSTEMS, ua);
  if (browser === null || os === null) return null;
  return { browser, os };
}