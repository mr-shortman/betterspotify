/**
 * Share target: Android sends `title`, `text` and `url` query params. Take the first link of a service that can be
 * imported from `url`, then `text`, then `title`; trailing punctuation from the surrounding sentence is removed.
 */
const MUSIC_LINK =
  /https?:\/\/(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|youtube-nocookie\.com|spotify\.com|spotify\.link|soundcloud\.com)\/\S*|\bspotify:(?:playlist|artist|album|track):\w+/i;

export interface ShareParams {
  url: string;
  text: string;
  title: string;
}

export function extractLink(params: ShareParams): string | null {
  for (const value of [params.url, params.text, params.title]) {
    const match = MUSIC_LINK.exec(value);
    if (match) return match[0].replace(/[.,)!“”"']+$/, "");
  }
  return null;
}
