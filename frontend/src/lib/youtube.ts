const YOUTUBE_HOSTS = ["youtube.com/", "youtu.be/", "music.youtube.com/", "youtube-nocookie.com/"];

export function looksLikeYoutubeUrl(text: string): boolean {
  const lower = text.toLowerCase();
  return YOUTUBE_HOSTS.some((host) => lower.includes(host));
}

/** In-app page for a YouTube Music artist or album link (SPEC §3.9), null for every other text. */
export function youtubeMusicPath(text: string): string | null {
  const match =
    /^(?:https?:\/\/)?music\.youtube\.com\/(?:channel\/(UC[\w-]{22})|browse\/(?:(UC[\w-]{22})|(MPREb_[\w-]+)))\/?(?:[?#].*)?$/.exec(
      text.trim(),
    );
  if (!match) return null;
  const albumId = match[3];
  return albumId ? `/ytmusic/albums/${albumId}` : `/ytmusic/artists/${match[1] ?? match[2]}`;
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
