import { useParams } from "react-router";
import { Link } from "react-router";
import { defineMessages, useT } from "../i18n";
import { AlbumsTab } from "./AlbumsTab";
import { ArtistsTab } from "./ArtistsTab";
import { LikedTab } from "./LikedTab";
import { PlaylistsTab } from "./PlaylistsTab";
import { TracksTab } from "./TracksTab";

const messages = defineMessages({
  en: {
    heading: "Library",
    playlists: "Playlists",
    liked: "Liked songs",
    artists: "Artists",
    albums: "Albums",
    tracks: "All tracks",
  },
  de: {
    heading: "Bibliothek",
    playlists: "Playlists",
    liked: "Favoriten",
    artists: "Künstler",
    albums: "Alben",
    tracks: "Alle Titel",
  },
});

const tabs = [
  { path: "playlists", label: "playlists" },
  { path: "liked", label: "liked" },
  { path: "artists", label: "artists" },
  { path: "albums", label: "albums" },
  { path: "tracks", label: "tracks" },
] as const;

type TabPath = (typeof tabs)[number]["path"];

/** The library page: five tabs as links; `/library` without a tab shows the Playlists tab. */
export function LibraryPage() {
  const t = useT(messages);
  const { tab } = useParams<{ tab?: string }>();
  const active: TabPath = tabs.some((entry) => entry.path === tab) ? (tab as TabPath) : "playlists";

  return (
    <div className="p-4 md:p-6">
      <h1 className="mb-4 text-2xl font-bold">{t("heading")}</h1>
      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-surface-hover" aria-label={t("heading")}>
        {tabs.map(({ path, label }) => (
          <Link
            key={path}
            to={`/library/${path}`}
            className={`whitespace-nowrap rounded-t-md px-3 py-2 text-sm font-medium transition-colors ${
              active === path
                ? "border-b-2 border-accent text-text"
                : "text-text-muted hover:bg-surface-hover hover:text-text"
            }`}
          >
            {t(label)}
          </Link>
        ))}
      </nav>
      {active === "playlists" && <PlaylistsTab />}
      {active === "liked" && <LikedTab />}
      {active === "artists" && <ArtistsTab />}
      {active === "albums" && <AlbumsTab />}
      {active === "tracks" && <TracksTab />}
    </div>
  );
}