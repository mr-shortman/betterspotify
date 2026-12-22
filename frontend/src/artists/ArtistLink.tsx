import { Link, type LinkProps } from "react-router";
import type { ArtistRef } from "../lib/types";

interface ArtistLinkProps extends Omit<LinkProps, "to" | "children"> {
  artist: ArtistRef;
}

/** Name of an artist of the library, leading to its page; also works inside the parent of a `.stretched` button. */
export function ArtistLink({ artist, className = "", ...props }: ArtistLinkProps) {
  return (
    <Link to={`/artists/${artist.id}`} className={`relative hover:underline ${className}`} {...props}>
      {artist.name}
    </Link>
  );
}
