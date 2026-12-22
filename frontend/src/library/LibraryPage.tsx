import { useState } from "react";
import { Plus } from "lucide-react";
import { Link, useParams } from "react-router";
import { defineMessages, useT } from "../i18n";
import { AddDialog } from "../import/AddDialog";
import { Button } from "../ui/Button";
import { chipRowClass } from "../ui/Chips";
import { AlbumsTab } from "./AlbumsTab";
import { ArtistsTab } from "./ArtistsTab";
import { LikedPage } from "./LikedPage";
import { PlaylistsTab } from "./PlaylistsTab";
import { TracksTab } from "./TracksTab";

const messages = defineMessages({
  en: {
    heading: "Library",
    playlists: "Playlists",
    add: "New",
    artists: "Artists",
    albums: "Albums",
    tracks: "Tracks",
  },
  de: {
    heading: "Bibliothek",
    playlists: "Playlists",
    add: "Neu",
    artists: "Künstler",
    albums: "Alben",
    tracks: "Titel",
  },
});

const tabs = [
  { path: "playlists", label: "playlists" },
  { path: "tracks", label: "tracks" },
  { path: "albums", label: "albums" },
  { path: "artists", label: "artists" },
] as const;

type TabPath = (typeof tabs)[number]["path"];

/** The library (SPEC §6.2): four tabs as links; the liked songs have their own page like a playlist. */
export function LibraryPage() {
  const t = useT(messages);
  const { tab } = useParams<{ tab?: string }>();
  const [addOpen, setAddOpen] = useState(false);
  if (tab === "liked") return <LikedPage />;
  const active: TabPath = tabs.some((entry) => entry.path === tab) ? (tab as TabPath) : "playlists";

  return (
    <div className="page space-y-5!">
      <div className="flex items-center justify-between gap-3">
        <h1>{t("heading")}</h1>
        <Button onClick={() => setAddOpen(true)}>
          <Plus size={18} aria-hidden="true" />
          {t("add")}
        </Button>
      </div>
      <nav className={chipRowClass} aria-label={t("heading")}>
        {tabs.map(({ path, label }) => (
          <Link
            key={path}
            to={`/library/${path}`}
            className="chip"
            aria-current={active === path ? "page" : undefined}
          >
            {t(label)}
          </Link>
        ))}
      </nav>
      {active === "playlists" && <PlaylistsTab />}
      {active === "tracks" && <TracksTab />}
      {active === "albums" && <AlbumsTab />}
      {active === "artists" && <ArtistsTab />}
      <AddDialog open={addOpen} onClose={() => setAddOpen(false)} />
    </div>
  );
}
