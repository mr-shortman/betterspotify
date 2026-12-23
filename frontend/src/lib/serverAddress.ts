/** The address of another server, as the user typed it. */

/**
 * Its origin, null when it is no address. Without a scheme it gets the one of this page: a server at home without https
 * is reached from another one like it, and a public one redirects to https by itself.
 */
export function originOf(input: string, scheme: string = window.location.protocol): string | null {
  const text = input.trim();
  if (text === "" || /\s/.test(text)) return null;
  try {
    const { protocol, origin } = new URL(text.includes("://") ? text : `${scheme}//${text}`);
    return protocol === "https:" || protocol === "http:" ? origin : null;
  } catch {
    return null;
  }
}

/** The page of the other server replaces this one. */
export function openServer(origin: string): void {
  window.location.assign(origin);
}

/** Started from the home screen or as an installed app of the browser. */
export function isInstalled(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches === true;
}
