/** Mobile tab bar (task 038, SPEC §6.1): Home, Search, Library and Import at the bottom, active tab highlighted. */
import { Download, Home, Library, Search, type LucideIcon } from "lucide-react";
import { NavLink } from "react-router";
import { defineMessages, useT } from "../i18n";

const messages = defineMessages({
  en: {
    appName: "betterspotify",
    home: "Home",
    search: "Search",
    library: "Library",
    import: "Import",
  },
  de: {
    appName: "betterspotify",
    home: "Startseite",
    search: "Suche",
    library: "Bibliothek",
    import: "Importieren",
  },
});

interface TabItem {
  to: string;
  label: "home" | "search" | "library" | "import";
  icon: LucideIcon;
  end?: boolean;
}

const tabs: TabItem[] = [
  { to: "/", label: "home", icon: Home, end: true },
  { to: "/search", label: "search", icon: Search },
  { to: "/library", label: "library", icon: Library },
  { to: "/import", label: "import", icon: Download },
];

export function MobileTabBar() {
  const t = useT(messages);
  return (
    <nav
      aria-label={t("appName")}
      className="flex min-h-14 shrink-0 border-t border-surface-hover bg-surface-raised pb-[env(safe-area-inset-bottom)]"
    >
      {tabs.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          className={({ isActive }) =>
            `flex flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium transition-colors ${
              isActive ? "text-accent" : "text-text-muted"
            }`
          }
        >
          <Icon size={20} aria-hidden="true" />
          <span className="truncate">{t(label)}</span>
        </NavLink>
      ))}
    </nav>
  );
}