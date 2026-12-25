/** What was heard last: the artists as pills, and the playlists, albums, radios and single songs it came from. */
import { Heart } from "lucide-react";
import { Link } from "react-router";
import { AlbumCard } from "../albums/AlbumCard";
import { defineMessages, useT } from "../i18n";
import type { RecentArtist, RecentItem, Track } from "../lib/types";
import { chipRowClass } from "../ui/Chips";
import { PlaylistCard } from "../playlists/PlaylistCard";
import { RadioCard } from "../radio/RadioItems";
import { Cover } from "../tracks/Cover";
import { CoverLink } from "../ui/CoverCard";
import { Row, rowCardClass } from "../ui/Row";
import { TrackCard } from "./TrackCard";

const messages = defineMessages({
  en: { artists: "Recently heard artists", recent: "Recently played", liked: "Liked songs", playlist: "Playlist" },
  de: { artists: "Zuletzt gehörte Künstler", recent: "Zuletzt gehört", liked: "Lieblingssongs", playlist: "Playlist" },
});

export function RecentArtists({ artists }: { artists: RecentArtist[] }) {
  const t = useT(messages);
  if (artists.length === 0) return null;
  return (
    <nav aria-label={t("artists")} className={chipRowClass}>
      {artists.map((artist) => (
        <Link key={artist.id} to={`/artists/${artist.id}`} className="chip pl-1.5!">
          <Cover id={artist.cover_id} size={120} className="size-8 rounded-full" />
          {artist.name}
        </Link>
      ))}
    </nav>
  );
}

function RecentCard({ item, onPlay }: { item: RecentItem; onPlay: (tracks: Track[], index: number) => void }) {
  const t = useT(messages);
  switch (item.type) {
    case "playlist":
      return <PlaylistCard playlist={item.playlist} />;
    case "album":
      return <AlbumCard album={item.album} />;
    case "radio":
      return <RadioCard radio={item.radio} />;
    case "liked":
      return (
        <CoverLink
          to="/library/liked"
          cover={
            <span className="hero flex h-full w-full items-center justify-center">
              <Heart size={48} fill="currentColor" aria-hidden="true" />
            </span>
          }
          title={t("liked")}
          subtitle={t("playlist")}
        />
      );
    case "track":
      return <TrackCard track={item.track} onPlay={() => onPlay([item.track], 0)} />;
  }
}

function keyOf(item: RecentItem): string {
  switch (item.type) {
    case "playlist":
      return `playlist-${item.playlist.id}`;
    case "album":
      return `album-${item.album.id}`;
    case "radio":
      return `radio-${item.radio.seed_track_id}`;
    case "track":
      return `track-${item.track.id}`;
    case "liked":
      return "liked";
  }
}

interface RecentRowProps {
  items: RecentItem[];
  onPlay: (tracks: Track[], index: number) => void;
}

export function RecentRow({ items, onPlay }: RecentRowProps) {
  const t = useT(messages);
  if (items.length === 0) return null;
  return (
    <Row title={t("recent")}>
      {items.map((item) => (
        <div key={keyOf(item)} className={rowCardClass}>
          <RecentCard item={item} onPlay={onPlay} />
        </div>
      ))}
    </Row>
  );
}
