/** Tab bar of phones (SPEC §6.1): Home, Search and Library, floating at the bottom edge. */
import { Home, Library, Search, type LucideIcon } from "lucide-react";
import { NavLink } from "react-router";
import { defineMessages, useT } from "../i18n";

const messages = defineMessages({
  en: { appName: "betterspotify", home: "Home", search: "Search", library: "Library" },
  de: { appName: "betterspotify", home: "Start", search: "Suchen", library: "Bibliothek" },
});

interface TabItem {
  to: string;
  label: "home" | "search" | "library";
  icon: LucideIcon;
  end?: boolean;
}

const tabs: TabItem[] = [
  { to: "/", label: "home", icon: Home, end: true },
  { to: "/search", label: "search", icon: Search },
  { to: "/library", label: "library", icon: Library },
];

export function MobileTabBar() {
  const t = useT(messages);
  return (
    <nav aria-label={t("appName")} className="floating flex h-16.5 shrink-0 rounded-full px-2">
      {tabs.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          className={({ isActive }) =>
            `flex flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-xs font-medium transition-colors ${
              isActive ? "text-text" : "text-text-muted"
            }`
          }
        >
          <Icon size={22} aria-hidden="true" />
          <span className="truncate">{t(label)}</span>
        </NavLink>
      ))}
    </nav>
  );
}
