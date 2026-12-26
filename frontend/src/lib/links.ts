import { looksLikeSpotifyUrl } from "./spotify";
import { looksLikeYoutubeUrl } from "./youtube";

/** Links of a service that music can be imported from; the server decides whether it knows the single link. */
export function looksLikeMusicLink(text: string): boolean {
  return looksLikeYoutubeUrl(text) || looksLikeSpotifyUrl(text) || text.toLowerCase().includes("soundcloud.com/");
}
