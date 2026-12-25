/** Settings page: one section per address, `/settings/:section`. */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { useParams } from "react-router";
import { useMe } from "../auth/useMe";
import { useLogout } from "../auth/useLogout";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { MIN_PASSWORD_LENGTH } from "../lib/password";
import { api } from "../lib/api";
import { formatRelative } from "../lib/format";
import { useConnection } from "../lib/connection";
import { DownloadsSection } from "../offline/DownloadsSection";
import { OfflineModeSetting } from "../offline/OfflineModeSetting";
import type { Me, SessionInfo } from "../lib/types";
import { desktopShell } from "../desktop/shell";
import { AnalyzePrivateSetting } from "./AnalyzePrivateSetting";
import { AppearanceSection } from "./AppearanceSection";
import { AppSection } from "./AppSection";
import { CrossfadeSetting } from "./CrossfadeSetting";
import { DesktopSection } from "./DesktopSection";
import { DevicesSection } from "./DevicesSection";
import { PrivateImportSetting } from "./PrivateImportSetting";
import { RadioHistorySetting } from "./RadioHistorySetting";
import { RadioListSetting } from "./RadioListSetting";
import { ServerSection } from "./ServerSection";
import { SmartShuffleSetting } from "./SmartShuffleSetting";
import { SETTINGS_SECTIONS, SettingsLayout, type SettingsSection } from "./SettingsLayout";
import { ShortcutSection } from "./ShortcutSection";
import { Button } from "../ui/Button";
import { appDeviceName, describeUserAgent } from "./userAgent";

const messages = defineMessages({
  en: {
    normalizeVolume: "Normalize volume",
    normalizeVolumeHint: "Louder tracks are turned down. Has no effect on iPhone/iPad.",
    logout: "Log out",
    password: "Password",
    currentPassword: "Current password",
    newPassword: "New password",
    repeatPassword: "Repeat new password",
    changePassword: "Change password",
    passwordMismatch: "The new passwords do not match.",
    passwordTooShort: "The password needs at least 10 characters.",
    passwordChanged: "Password changed.",
    sessions: "Active sessions",
    thisDevice: "This device",
    signOut: "Sign out",
    unknownDevice: "Unknown device",
    deviceLine: "{browser} on {os}",
    lastSeen: "Last seen {when}",
  },
  de: {
    normalizeVolume: "Lautstärke normalisieren",
    normalizeVolumeHint: "Lautere Titel werden leiser gestellt. Hat auf iPhone/iPad keine Wirkung.",
    logout: "Abmelden",
    password: "Passwort",
    currentPassword: "Aktuelles Passwort",
    newPassword: "Neues Passwort",
    repeatPassword: "Neues Passwort wiederholen",
    changePassword: "Passwort ändern",
    passwordMismatch: "Die neuen Passwörter stimmen nicht überein.",
    passwordTooShort: "Das Passwort braucht mindestens 10 Zeichen.",
    passwordChanged: "Passwort geändert.",
    sessions: "Aktive Sitzungen",
    thisDevice: "Dieses Gerät",
    signOut: "Abmelden",
    unknownDevice: "Unbekanntes Gerät",
    deviceLine: "{browser} auf {os}",
    lastSeen: "Zuletzt aktiv {when}",
  },
});

const inputClass = "field mt-1.5";

function isSection(value: string | undefined): value is SettingsSection {
  return SETTINGS_SECTIONS.some((section) => section === value);
}

export function SettingsPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const me = useMe();
  const queryClient = useQueryClient();
  const { section: param } = useParams<{ section?: string }>();
  const section = isSection(param) ? param : "appearance";
  const { logout, pending } = useLogout();
  const offlineMode = useConnection((state) => state.offlineMode);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const patchMe = useMutation({
    mutationFn: (patch: Pick<Me, "normalize_volume">) =>
      api.patch<Me>("/api/me", patch),
    onSuccess: (user) => queryClient.setQueryData(["me"], user),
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

  function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    if (newPassword !== repeatPassword) {
      setPasswordError(t("passwordMismatch"));
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setPasswordError(t("passwordTooShort"));
      return;
    }
    setPasswordError(null);
    changePassword.mutate({ current: currentPassword, next: newPassword });
  }

  const user = me.data;
  if (!user) return null;

  return (
    <SettingsLayout active={section}>
      {section === "appearance" && <AppearanceSection user={user} />}
      {section === "playback" && (
        <>
          <section>
            <label className="flex items-center justify-between gap-6">
              <span>
                <span className="block font-semibold">{t("normalizeVolume")}</span>
                <span className="mt-0.5 block text-sm text-text-muted">{t("normalizeVolumeHint")}</span>
              </span>
              <input
                type="checkbox"
                className="switch"
                checked={user.normalize_volume}
                onChange={(event) => patchMe.mutate({ normalize_volume: event.target.checked })}
              />
            </label>
          </section>
          {patchMe.isError && (
            <p className="text-sm text-danger" role="alert">
              {errorMessage(patchMe.error, locale)}
            </p>
          )}
          <CrossfadeSetting user={user} />
          <SmartShuffleSetting user={user} />
        </>
      )}
      {section === "devices" && (
        <>
          <DesktopSection />
          <DevicesSection />
        </>
      )}
      {section === "offline" && (
        <>
          <OfflineModeSetting />
          <DownloadsSection />
          {!desktopShell() && <AppSection />}
        </>
      )}
      {section === "account" && (
        <>
          <section className="card flex items-center gap-4">
            <span
              aria-hidden="true"
              className="hero flex size-12 shrink-0 items-center justify-center rounded-full text-lg font-semibold uppercase"
            >
              {user.username.slice(0, 1)}
            </span>
            <span className="min-w-0 flex-1 truncate text-lg font-semibold">{user.username}</span>
            <Button disabled={pending || offlineMode} onClick={() => void logout()}>
              <LogOut size={18} aria-hidden="true" />
              {t("logout")}
            </Button>
          </section>
          <ServerSection />
          <PrivateImportSetting user={user} />
          <AnalyzePrivateSetting user={user} />
          <RadioListSetting user={user} />
          <RadioHistorySetting />
          <section className="space-y-3">
            <h2>{t("password")}</h2>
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
              <p className="text-sm text-danger" role="alert">
                {passwordError}
              </p>
            )}
            {changePassword.isError && (
              <p className="text-sm text-danger" role="alert">
                {errorMessage(changePassword.error, locale)}
              </p>
            )}
            {changePassword.isSuccess && (
              <p className="text-sm text-accent" role="status">
                {t("passwordChanged")}
              </p>
            )}
          </section>

          <section className="space-y-3">
            <h2>{t("sessions")}</h2>
            <ul className="space-y-2">
              {(sessions.data ?? []).map((session) => {
                const device = describeUserAgent(session.user_agent);
                return (
                  <li
                    key={session.id}
                    className="flex items-center justify-between gap-3 rounded-2xl bg-surface-raised px-4 py-3"
                  >
                    <div>
                      <div className="text-sm font-medium">
                        {device
                          ? t("deviceLine", { browser: device.browser, os: device.os })
                          : (appDeviceName(session.user_agent) ?? t("unknownDevice"))}
                        {session.current && (
                          <span className="ml-2 rounded-full bg-accent/20 px-2.5 py-0.5 text-xs text-accent">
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
        </>
      )}
    </SettingsLayout>
  );
}
