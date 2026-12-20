/**
 * Share target (SPEC §6.4): Android sends `title`, `text` and `url` query params. Take the first YouTube URL
 * from `url`, then `text`, then `title`; trailing punctuation from the surrounding sentence is removed.
 */
const YOUTUBE_URL = /https?:\/\/\S*(?:youtube\.com|youtu\.be)\S*/;

export interface ShareParams {
  url: string;
  text: string;
  title: string;
}

export function extractYoutubeUrl(params: ShareParams): string | null {
  for (const value of [params.url, params.text, params.title]) {
    const match = value.match(YOUTUBE_URL);
    if (!match) continue;
    return match[0].replace(/[.,)]+$/, "");
  }
  return null;
}