/** Settings page (SPEC §6.2, §6.3, appendix B "Me"): appearance, playback, password and sessions. */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMe } from "../auth/useMe";
import { detectLocale, defineMessages, useLocale, useT, type Locale } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatRelative } from "../lib/format";
import { DownloadsSection } from "../offline/DownloadsSection";
import type { Me, SessionInfo, Theme } from "../lib/types";
import { DevicesSection } from "./DevicesSection";
import { InstallSection } from "./InstallSection";
import { ShortcutSection } from "./ShortcutSection";
import { Button } from "../ui/Button";
import { appDeviceName, describeUserAgent } from "./userAgent";

const messages = defineMessages({
  en: {
    title: "Settings",
    appearance: "Appearance",
    theme: "Theme",
    themeDark: "Dark",
    themeLight: "Light",
    language: "Language",
    languageBrowser: "Browser default",
    languageEn: "English",
    languageDe: "Deutsch",
    playback: "Playback",
    normalizeVolume: "Normalize volume",
    normalizeVolumeHint: "Louder tracks are turned down. Has no effect on iPhone/iPad.",
    password: "Password",
    currentPassword: "Current password",
    newPassword: "New password",
    repeatPassword: "Repeat new password",
    changePassword: "Change password",
    passwordMismatch: "The new passwords do not match.",
    passwordTooShort: "The password needs at least 8 characters.",
    passwordChanged: "Password changed.",
    sessions: "Active sessions",
    thisDevice: "This device",
    signOut: "Sign out",
    unknownDevice: "Unknown device",
    deviceLine: "{browser} on {os}",
    lastSeen: "Last seen {when}",
  },
  de: {
    title: "Einstellungen",
    appearance: "Darstellung",
    theme: "Design",
    themeDark: "Dunkel",
    themeLight: "Hell",
    language: "Sprache",
    languageBrowser: "Browserstandard",
    languageEn: "Englisch",
    languageDe: "Deutsch",
    playback: "Wiedergabe",
    normalizeVolume: "Lautstärke normalisieren",
    normalizeVolumeHint: "Lautere Titel werden leiser gestellt. Hat auf iPhone/iPad keine Wirkung.",
    password: "Passwort",
    currentPassword: "Aktuelles Passwort",
    newPassword: "Neues Passwort",
    repeatPassword: "Neues Passwort wiederholen",
    changePassword: "Passwort ändern",
    passwordMismatch: "Die neuen Passwörter stimmen nicht überein.",
    passwordTooShort: "Das Passwort braucht mindestens 8 Zeichen.",
    passwordChanged: "Passwort geändert.",
    sessions: "Aktive Sitzungen",
    thisDevice: "Dieses Gerät",
    signOut: "Abmelden",
    unknownDevice: "Unbekanntes Gerät",
    deviceLine: "{browser} auf {os}",
    lastSeen: "Zuletzt aktiv {when}",
  },
});

const THEMES: readonly Theme[] = ["dark", "light"];

const inputClass = "mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2";

export function SettingsPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const me = useMe();
  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const patchMe = useMutation({
    mutationFn: (patch: Partial<Pick<Me, "locale" | "theme" | "normalize_volume">>) =>
      api.patch<Me>("/api/me", patch),
    onSuccess: (user) => {
      queryClient.setQueryData(["me"], user);
      document.documentElement.classList.toggle("light", user.theme === "light");
      document.documentElement.classList.toggle("dark", user.theme === "dark");
    },
  });

  const sessions = useQuery({
    queryKey: ["sessions"],
    queryFn: () => api.get<SessionInfo[]>("/api/me/sessions"),
  });

  const changePassword = useMutation({
    mutationFn: (passwords: { current: string; next: string }) =>
      api.post<void>("/api/me/password", {
        current_password: passwords.current,
        new_password: passwords.next,
      }),
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setRepeatPassword("");
      // Changing the password revokes every other session; refetch so the list stays truthful.
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });

  const revokeSession = useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/me/sessions/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });

  function handleTheme(theme: Theme) {
    // Apply immediately; the PATCH answer keeps `["me"]` and the classes in sync.
    document.documentElement.classList.toggle("light", theme === "light");
    document.documentElement.classList.toggle("dark", theme === "dark");
    patchMe.mutate({ theme });
  }

  function handleLocaleChange(value: string) {
    if (value === "browser") {
      useLocale.getState().setLocale(detectLocale(null, navigator.language));
      patchMe.mutate({ locale: null });
    } else {
      const next = value as Locale;
      useLocale.getState().setLocale(next);
      patchMe.mutate({ locale: next });
    }
  }

  function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    if (newPassword !== repeatPassword) {
      setPasswordError(t("passwordMismatch"));
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError(t("passwordTooShort"));
      return;
    }
    setPasswordError(null);
    changePassword.mutate({ current: currentPassword, next: newPassword });
  }

  const user = me.data;
  if (!user) return null;

  return (
    <div className="mx-auto max-w-2xl space-y-8 p-8">
      <h1 className="text-2xl font-bold">{t("title")}</h1>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t("appearance")}</h2>
        <div>
          <span className="block text-sm font-medium">{t("theme")}</span>
          <div className="mt-1 flex gap-2">
            {THEMES.map((theme) => (
              <Button
                key={theme}
                size="sm"
                variant={user.theme === theme ? "primary" : "secondary"}
                onClick={() => handleTheme(theme)}
              >
                {theme === "dark" ? t("themeDark") : t("themeLight")}
              </Button>
            ))}
          </div>
        </div>
        <div>
          <label htmlFor="settings-language" className="block text-sm font-medium">
            {t("language")}
          </label>
          <select
            id="settings-language"
            className={inputClass}
            value={user.locale ?? "browser"}
            onChange={(event) => handleLocaleChange(event.target.value)}
          >
            <option value="browser">{t("languageBrowser")}</option>
            <option value="en">{t("languageEn")}</option>
            <option value="de">{t("languageDe")}</option>
          </select>
        </div>
        {patchMe.isError && (
          <p className="text-sm text-red-400" role="alert">
            {errorMessage(patchMe.error, locale)}
          </p>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{t("playback")}</h2>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={user.normalize_volume}
            onChange={(event) => patchMe.mutate({ normalize_volume: event.target.checked })}
          />
          <span>{t("normalizeVolume")}</span>
        </label>
        <p className="text-sm text-text-muted">{t("normalizeVolumeHint")}</p>
      </section>

      <DevicesSection />

      <DownloadsSection />

      <InstallSection />

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("password")}</h2>
        <form className="max-w-sm space-y-3" onSubmit={handlePasswordSubmit}>
          <div>
            <label htmlFor="settings-current-password" className="block text-sm font-medium">
              {t("currentPassword")}
            </label>
            <input
              id="settings-current-password"
              type="password"
              className={inputClass}
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          <div>
            <label htmlFor="settings-new-password" className="block text-sm font-medium">
              {t("newPassword")}
            </label>
            <input
              id="settings-new-password"
              type="password"
              className={inputClass}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              autoComplete="new-password"
              required
            />
          </div>
          <div>
            <label htmlFor="settings-repeat-password" className="block text-sm font-medium">
              {t("repeatPassword")}
            </label>
            <input
              id="settings-repeat-password"
              type="password"
              className={inputClass}
              value={repeatPassword}
              onChange={(event) => setRepeatPassword(event.target.value)}
              autoComplete="new-password"
              required
            />
          </div>
          <Button type="submit" variant="primary" disabled={changePassword.isPending}>
            {t("changePassword")}
          </Button>
        </form>
        {passwordError !== null && (
          <p className="text-sm text-red-400" role="alert">
            {passwordError}
          </p>
        )}
        {changePassword.isError && (
          <p className="text-sm text-red-400" role="alert">
            {errorMessage(changePassword.error, locale)}
          </p>
        )}
        {changePassword.isSuccess && (
          <p className="text-sm text-green-400" role="status">
            {t("passwordChanged")}
          </p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("sessions")}</h2>
        <ul className="space-y-2">
          {(sessions.data ?? []).map((session) => {
            const device = describeUserAgent(session.user_agent);
            return (
              <li
                key={session.id}
                className="flex items-center justify-between gap-3 rounded-lg bg-surface-raised px-4 py-3"
              >
                <div>
                  <div className="text-sm font-medium">
                    {device
                      ? t("deviceLine", { browser: device.browser, os: device.os })
                      : (appDeviceName(session.user_agent) ?? t("unknownDevice"))}
                    {session.current && (
                      <span className="ml-2 rounded bg-accent/20 px-2 py-0.5 text-xs text-accent">
                        {t("thisDevice")}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-text-muted">
                    {t("lastSeen", { when: formatRelative(session.last_seen_at, locale) })}
                  </div>
                </div>
                {!session.current && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={revokeSession.isPending}
                    onClick={() => revokeSession.mutate(session.id)}
                  >
                    {t("signOut")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <ShortcutSection />
    </div>
  );
}