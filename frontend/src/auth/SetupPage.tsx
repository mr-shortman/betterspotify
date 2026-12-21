/** First-run setup page (SPEC appendix B "Auth"): creates the first user, which becomes the admin. */
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { clearApiCache } from "../lib/apiCache";
import type { Me } from "../lib/types";
import { useAuthStatus } from "./useMe";

const messages = defineMessages({
  en: {
    appName: "betterspotify",
    title: "Create your account",
    subtitle: "This first account becomes the admin of the server.",
    username: "Username",
    password: "Password",
    submit: "Create account",
  },
  de: {
    appName: "betterspotify",
    title: "Konto erstellen",
    subtitle: "Dieses erste Konto wird der Admin des Servers.",
    username: "Benutzername",
    password: "Passwort",
    submit: "Konto erstellen",
  },
});

export function SetupPage() {
  const t = useT(messages);
  const locale = useLocale((s) => s.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const status = useAuthStatus();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const setup = useMutation({
    mutationFn: (credentials: { username: string; password: string }) =>
      api.post<Me>("/api/auth/setup", credentials),
    onSuccess: async (user) => {
      await clearApiCache();
      queryClient.setQueryData(["me"], user);
      queryClient.setQueryData(["auth-status"], { setup_required: false });
      navigate("/");
    },
  });

  // Redirect only when setup was already done; after a successful setup of our own, enter the app.
  if (status.data && !status.data.setup_required && !setup.isSuccess) {
    return <Navigate to="/login" replace />;
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setup.mutate({ username, password });
  }

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-lg bg-surface-raised p-8">
        <div className="mb-6 flex items-center justify-center gap-2">
          <img src="/icon.svg" alt="" className="h-8 w-8" />
          <span className="text-lg font-bold">{t("appName")}</span>
        </div>
        <h1 className="text-xl font-bold">{t("title")}</h1>
        <p className="mt-1 text-sm text-text-muted">{t("subtitle")}</p>
        <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
          <div>
            <label htmlFor="setup-username" className="block text-sm font-medium">
              {t("username")}
            </label>
            <input
              id="setup-username"
              className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              required
            />
          </div>
          <div>
            <label htmlFor="setup-password" className="block text-sm font-medium">
              {t("password")}
            </label>
            <input
              id="setup-password"
              type="password"
              className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          <button
            type="submit"
            className="w-full rounded bg-accent px-3 py-2 font-medium text-white disabled:opacity-50"
            disabled={setup.isPending}
          >
            {t("submit")}
          </button>
        </form>
        {setup.isError && (
          <p className="mt-4 text-sm text-red-400" role="alert">
            {errorMessage(setup.error, locale)}
          </p>
        )}
      </div>
    </main>
  );
}