/** Login page (SPEC appendix B "Auth"): logs in and returns to the `?next=` path. */
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { clearApiCache } from "../lib/apiCache";
import type { Me } from "../lib/types";

const messages = defineMessages({
  en: {
    appName: "betterspotify",
    title: "Log in",
    subtitle: "Log in with your account.",
    username: "Username",
    password: "Password",
    submit: "Log in",
  },
  de: {
    appName: "betterspotify",
    title: "Anmelden",
    subtitle: "Melde dich mit deinem Konto an.",
    username: "Benutzername",
    password: "Passwort",
    submit: "Anmelden",
  },
});

export function LoginPage() {
  const t = useT(messages);
  const locale = useLocale((s) => s.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const nextParam = searchParams.get("next");
  const next =
    nextParam !== null && nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/";

  const login = useMutation({
    mutationFn: (credentials: { username: string; password: string }) =>
      api.post<Me>("/api/auth/login", credentials),
    onSuccess: async (user) => {
      await clearApiCache();
      queryClient.setQueryData(["me"], user);
      queryClient.setQueryData(["auth-status"], { setup_required: false });
      navigate(next);
    },
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    login.mutate({ username, password });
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
            <label htmlFor="login-username" className="block text-sm font-medium">
              {t("username")}
            </label>
            <input
              id="login-username"
              className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              required
            />
          </div>
          <div>
            <label htmlFor="login-password" className="block text-sm font-medium">
              {t("password")}
            </label>
            <input
              id="login-password"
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
            disabled={login.isPending}
          >
            {t("submit")}
          </button>
        </form>
        {login.isError && (
          <p className="mt-4 text-sm text-red-400" role="alert">
            {errorMessage(login.error, locale)}
          </p>
        )}
      </div>
    </main>
  );
}