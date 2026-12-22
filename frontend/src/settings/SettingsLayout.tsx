/** Head of the settings: title and one tab per section (SPEC §6.2). The admin area is a tab as well. */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useMe } from "../auth/useMe";
import { defineMessages, useT } from "../i18n";
import { chipRowClass } from "../ui/Chips";

const messages = defineMessages({
  en: {
    title: "Settings",
    appearance: "Appearance",
    playback: "Playback",
    devices: "Devices",
    offline: "Offline",
    account: "Account",
    admin: "Admin",
  },
  de: {
    title: "Einstellungen",
    appearance: "Darstellung",
    playback: "Wiedergabe",
    devices: "Geräte",
    offline: "Offline",
    account: "Konto",
    admin: "Verwaltung",
  },
});

export const SETTINGS_SECTIONS = ["appearance", "playback", "devices", "offline", "account"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

interface SettingsLayoutProps {
  active: SettingsSection | "admin";
  children: ReactNode;
}

export function SettingsLayout({ active, children }: SettingsLayoutProps) {
  const t = useT(messages);
  const isAdmin = useMe().data?.role === "admin";
  return (
    <div className="page">
      <h1>{t("title")}</h1>
      <nav className={chipRowClass} aria-label={t("title")}>
        {SETTINGS_SECTIONS.map((section) => (
          <Link
            key={section}
            to={`/settings/${section}`}
            className="chip"
            aria-current={active === section ? "page" : undefined}
          >
            {t(section)}
          </Link>
        ))}
        {isAdmin && (
          <Link to="/admin" className="chip" aria-current={active === "admin" ? "page" : undefined}>
            {t("admin")}
          </Link>
        )}
      </nav>
      <div className="max-w-3xl space-y-9">{children}</div>
    </div>
  );
}
