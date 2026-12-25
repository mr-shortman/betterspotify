/** Sidebar of wide windows: Home, Library and the user's playlists; only icons and covers below 1024 px. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Heart, Home, Library, Plus, type LucideIcon } from "lucide-react";
import { NavLink } from "react-router";
import { defineMessages, useT } from "../i18n";
import { api } from "../lib/api";
import type { Playlist } from "../lib/types";
import { NewPlaylistDialog } from "../playlists/NewPlaylistDialog";
import { PlaylistCover } from "../playlists/PlaylistCover";
import { usePlaylistMenu } from "../playlists/PlaylistMenu";
import { useListedRadios } from "../radio/actions";
import { RadioLine } from "../radio/RadioItems";
import { IconButton } from "../ui/Button";
import { LogoNote } from "../ui/Logo";

const messages = defineMessages({
  en: {
    appName: "Homejam",
    home: "Home",
    library: "Library",
    playlists: "Playlists",
    newPlaylist: "New playlist",
    liked: "Liked songs",
  },
  de: {
    appName: "Homejam",
    home: "Start",
    library: "Bibliothek",
    playlists: "Playlists",
    newPlaylist: "Neue Playlist",
    liked: "Lieblingssongs",
  },
});

interface NavItem {
  to: string;
  label: "home" | "library";
  icon: LucideIcon;
  end?: boolean;
}

const mainNav: NavItem[] = [
  { to: "/", label: "home", icon: Home, end: true },
  { to: "/library", label: "library", icon: Library },
];

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `flex min-h-11.5 shrink-0 items-center gap-3 rounded-2xl px-3 font-medium transition-colors max-lg:justify-center max-lg:px-0 ${
    isActive ? "bg-surface-raised text-text" : "text-text-muted hover:text-text"
  }`;

const playlistClass = ({ isActive }: { isActive: boolean }) =>
  `flex min-h-12.5 items-center gap-3 rounded-2xl px-2.5 transition-colors hover:bg-surface-raised max-lg:justify-center max-lg:px-0 ${
    isActive ? "bg-surface-raised" : ""
  }`;

function PlaylistItem({ playlist }: { playlist: Playlist }) {
  const { onContextMenu, menu } = usePlaylistMenu(playlist);
  return (
    <li>
      <NavLink
        to={`/playlists/${playlist.id}`}
        className={playlistClass}
        title={playlist.name}
        onContextMenu={onContextMenu}
      >
        <PlaylistCover playlist={playlist} size={120} className="size-9 shrink-0 rounded-lg" />
        <span className="min-w-0 flex-1 truncate max-lg:sr-only">{playlist.name}</span>
      </NavLink>
      {menu}
    </li>
  );
}

export function Sidebar() {
  const t = useT(messages);
  const [dialogOpen, setDialogOpen] = useState(false);
  const playlists = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  });
  const radios = useListedRadios();

  return (
    <aside className="hidden w-19 shrink-0 flex-col overflow-hidden px-3 pt-2 md:flex lg:w-58">
      <div className="mb-4 flex items-center gap-2 px-2 max-lg:justify-center max-lg:px-0">
        <LogoNote className="h-7 w-7 shrink-0 text-accent" />
        <span className="truncate text-lg font-semibold tracking-tight max-lg:hidden">{t("appName")}</span>
      </div>
      <nav className="flex flex-col gap-1" aria-label={t("appName")}>
        {mainNav.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={linkClass} title={t(label)}>
            <Icon size={20} aria-hidden="true" className="shrink-0" />
            <span className="max-lg:sr-only">{t(label)}</span>
          </NavLink>
        ))}
      </nav>
      <div className="mt-4 flex min-h-11 items-center justify-between pl-3 max-lg:justify-center max-lg:pl-0">
        <h2 className="text-base! font-normal! text-text-muted max-lg:sr-only">{t("playlists")}</h2>
        <IconButton label={t("newPlaylist")} onClick={() => setDialogOpen(true)}>
          <Plus size={20} aria-hidden="true" />
        </IconButton>
      </div>
      <ul className="no-scrollbar min-h-0 flex-1 overflow-y-auto pb-3">
        <li>
          <NavLink to="/library/liked" className={playlistClass} title={t("liked")}>
            <span className="hero flex size-9 shrink-0 items-center justify-center rounded-lg">
              <Heart size={16} fill="currentColor" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1 truncate max-lg:sr-only">{t("liked")}</span>
          </NavLink>
        </li>
        {radios.map((radio) => (
          <RadioLine key={radio.seed_track_id} radio={radio} className={playlistClass} />
        ))}
        {(playlists.data ?? []).map((playlist) => (
          <PlaylistItem key={playlist.id} playlist={playlist} />
        ))}
      </ul>
      <NewPlaylistDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </aside>
  );
}
