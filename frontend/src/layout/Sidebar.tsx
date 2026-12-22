import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  Home,
  Library,
  LogOut,
  Search,
  Settings as SettingsIcon,
  Shield,
  type LucideIcon,
} from "lucide-react";
import { NavLink, useNavigate } from "react-router";
import { useMe } from "../auth/useMe";
import { defineMessages, useT } from "../i18n";
import { api } from "../lib/api";
import { clearApiCache } from "../lib/apiCache";
import { playerSync } from "../player/session";
import type { Playlist } from "../lib/types";
import { PlaylistCover } from "../playlists/PlaylistCover";

const messages = defineMessages({
  en: {
    appName: "betterspotify",
    home: "Home",
    search: "Search",
    library: "Library",
    import: "Import",
    settings: "Settings",
    admin: "Admin",
    logout: "Log out",
    playlists: "Playlists",
  },
  de: {
    appName: "betterspotify",
    home: "Startseite",
    search: "Suche",
    library: "Bibliothek",
    import: "Importieren",
    settings: "Einstellungen",
    admin: "Admin",
    logout: "Abmelden",
    playlists: "Playlists",
  },
});

interface NavItem {
  to: string;
  label: "home" | "search" | "library" | "import";
  icon: LucideIcon;
  end?: boolean;
}

const mainNav: NavItem[] = [
  { to: "/", label: "home", icon: Home, end: true },
  { to: "/search", label: "search", icon: Search },
  { to: "/library", label: "library", icon: Library },
  { to: "/import", label: "import", icon: Download },
];

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
    isActive ? "bg-surface-hover text-text" : "text-text-muted hover:bg-surface-hover hover:text-text"
  }`;

export function Sidebar() {
  const t = useT(messages);
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [loggingOut, setLoggingOut] = useState(false);
  const isAdmin = me.data?.role === "admin";
  const playlists = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  });

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      playerSync.loggedOut();
      await api.post("/api/auth/logout");
      await clearApiCache();
      queryClient.clear();
      navigate("/login", { replace: true });
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-surface-hover bg-surface-raised p-4 md:flex">
      <div className="mb-6 flex items-center gap-2 px-2">
        <img src="/icon.svg" alt="" className="h-8 w-8" />
        <span className="text-lg font-bold">{t("appName")}</span>
      </div>
      <nav className="flex flex-col gap-1" aria-label={t("appName")}>
        {mainNav.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={linkClass}>
            <Icon size={18} aria-hidden="true" />
            <span>{t(label)}</span>
          </NavLink>
        ))}
      </nav>
      {playlists.data && playlists.data.length > 0 && (
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
          <h2 className="px-3 pb-1 text-xs font-semibold uppercase text-text-muted">{t("playlists")}</h2>
          <ul className="space-y-1">
            {playlists.data.map((playlist) => (
              <li key={playlist.id}>
                <NavLink to={`/playlists/${playlist.id}`} className={linkClass}>
                  <PlaylistCover playlist={playlist} size={24} />
                  <span className="min-w-0 flex-1 truncate">{playlist.name}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-auto flex flex-col gap-1 border-t border-surface-hover pt-3">
        <NavLink to="/settings" className={linkClass}>
          <SettingsIcon size={18} aria-hidden="true" />
          <span>{t("settings")}</span>
        </NavLink>
        {isAdmin && (
          <NavLink to="/admin" className={linkClass}>
            <Shield size={18} aria-hidden="true" />
            <span>{t("admin")}</span>
          </NavLink>
        )}
        <button
          type="button"
          className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-text-muted transition-colors hover:bg-surface-hover hover:text-text disabled:opacity-50"
          onClick={handleLogout}
          disabled={loggingOut}
        >
          <LogOut size={18} aria-hidden="true" />
          <span>{t("logout")}</span>
        </button>
      </div>
    </aside>
  );
}
