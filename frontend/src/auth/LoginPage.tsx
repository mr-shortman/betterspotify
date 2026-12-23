/** Login page: logs in and returns to the `?next=` path. */
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { AuthLayout } from "./AuthLayout";
import { api } from "../lib/api";
import { clearApiCache } from "../lib/apiCache";
import type { Me } from "../lib/types";

const messages = defineMessages({
  en: {
    title: "Log in",
    subtitle: "Log in with your account.",
    username: "Username",
    password: "Password",
    submit: "Log in",
  },
  de: {
    title: "Anmelden",
    subtitle: "Melde dich mit deinem Konto an.",
    username: "Benutzername",
    password: "Passwort",
    submit: "Anmelden",
  },
});

/** A link to the login must not lead to another site afterwards; browsers also read `/\\host` as one. */
export function ownPath(next: string | null): string {
  if (next === null || !next.startsWith("/")) return "/";
  try {
    const url = new URL(next, window.location.origin);
    return url.origin === window.location.origin ? url.pathname + url.search + url.hash : "/";
  } catch {
    return "/";
  }
}

export function LoginPage() {
  const t = useT(messages);
  const locale = useLocale((s) => s.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const next = ownPath(searchParams.get("next"));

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
    <AuthLayout title={t("title")} subtitle={t("subtitle")} afterServer>
        <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
          <div>
            <label htmlFor="login-username" className="block text-sm font-medium">
              {t("username")}
            </label>
            <input
              id="login-username"
              className="field mt-1.5"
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
              className="field mt-1.5"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          <button
            type="submit"
            className="inline-flex h-12 w-full items-center justify-center rounded-full bg-accent font-semibold text-on-accent disabled:opacity-50"
            disabled={login.isPending}
          >
            {t("submit")}
          </button>
        </form>
        {login.isError && (
          <p className="mt-4 text-sm text-danger" role="alert">
            {errorMessage(login.error, locale)}
          </p>
        )}
    </AuthLayout>
  );
}