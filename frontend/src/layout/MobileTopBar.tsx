/** Slim mobile top bar (task 038, SPEC §6.1): app icon and name plus a profile menu with Settings, Admin and Log out. */
import { useState } from "react";
import { CircleUser, LogOut, Settings as SettingsIcon, Shield } from "lucide-react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useMe } from "../auth/useMe";
import { defineMessages, useT } from "../i18n";
import { api } from "../lib/api";
import { clearApiCache } from "../lib/apiCache";
import { playerSync } from "../player/session";
import { IconButton } from "../ui/Button";
import { Menu, type MenuItem } from "../ui/Menu";

const messages = defineMessages({
  en: {
    appName: "betterspotify",
    profile: "Profile",
    settings: "Settings",
    admin: "Admin",
    logout: "Log out",
  },
  de: {
    appName: "betterspotify",
    profile: "Profil",
    settings: "Einstellungen",
    admin: "Admin",
    logout: "Abmelden",
  },
});

export function MobileTopBar() {
  const t = useT(messages);
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [loggingOut, setLoggingOut] = useState(false);
  const isAdmin = me.data?.role === "admin";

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

  const items: MenuItem[] = [
    {
      label: t("settings"),
      icon: <SettingsIcon size={16} aria-hidden="true" />,
      onSelect: () => navigate("/settings"),
    },
    ...(isAdmin
      ? [
          {
            label: t("admin"),
            icon: <Shield size={16} aria-hidden="true" />,
            onSelect: () => navigate("/admin"),
          },
        ]
      : []),
    { separator: true },
    {
      label: t("logout"),
      icon: <LogOut size={16} aria-hidden="true" />,
      onSelect: handleLogout,
      disabled: loggingOut,
    },
  ];

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-surface-hover bg-surface-raised px-4 md:hidden">
      <img src="/icon.svg" alt="" className="h-7 w-7" />
      <span className="min-w-0 flex-1 truncate text-base font-bold">{t("appName")}</span>
      <Menu
        trigger={(props) => (
          <IconButton label={t("profile")} size="sm" {...props}>
            <CircleUser size={22} aria-hidden="true" />
          </IconButton>
        )}
        items={items}
      />
    </header>
  );
}