import { Fragment } from "react";
import { Link } from "react-router";
import type { YtMusicRelease, YtMusicTrack } from "../lib/types";

/** Artists of a YouTube Music song or album; those with a page there are links to it. */
export function ArtistNames({ of: { artists, artist_ids: ids } }: { of: YtMusicTrack | YtMusicRelease }) {
  return artists.map((name, index) => (
    <Fragment key={`${name}-${index}`}>
      {index > 0 && ", "}
      {ids[index] ? (
        <Link to={`/ytmusic/artists/${ids[index]}`} className="relative hover:underline">
          {name}
        </Link>
      ) : (
        name
      )}
    </Fragment>
  ));
}
