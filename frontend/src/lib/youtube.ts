const YOUTUBE_HOSTS = ["youtube.com/", "youtu.be/", "music.youtube.com/", "youtube-nocookie.com/"];

export function looksLikeYoutubeUrl(text: string): boolean {
  const lower = text.toLowerCase();
  return YOUTUBE_HOSTS.some((host) => lower.includes(host));
}

export function splitLinks(text: string): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    links.push(trimmed);
  }
  return links;
}
