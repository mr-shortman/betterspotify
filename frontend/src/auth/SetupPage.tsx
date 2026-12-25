/** First-run setup page: creates the first user, which becomes the admin. */
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { AuthLayout } from "./AuthLayout";
import { api } from "../lib/api";
import { clearApiCache } from "../lib/apiCache";
import type { Me } from "../lib/types";
import { useAuthStatus } from "./useMe";

const messages = defineMessages({
  en: {
    title: "Create your account",
    subtitle: "This first account becomes the admin of the server.",
    username: "Username",
    password: "Password",
    code: "Setup code",
    codeHint: "It is in the log of the server: docker compose logs homejam",
    submit: "Create account",
  },
  de: {
    title: "Konto erstellen",
    subtitle: "Dieses erste Konto wird der Admin des Servers.",
    username: "Benutzername",
    password: "Passwort",
    code: "Einrichtungscode",
    codeHint: "Er steht im Log des Servers: docker compose logs homejam",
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
  // The link in the log and from setup.sh brings the code behind the #.
  const { hash } = useLocation();
  const [code, setCode] = useState(hash.slice(1));

  const setup = useMutation({
    mutationFn: (credentials: { username: string; password: string; code: string }) =>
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
    setup.mutate({ username, password, code });
  }

  return (
    <AuthLayout title={t("title")} subtitle={t("subtitle")} afterServer>
        <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
          <div>
            <label htmlFor="setup-username" className="block text-sm font-medium">
              {t("username")}
            </label>
            <input
              id="setup-username"
              className="field mt-1.5"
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
              className="field mt-1.5"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
              required
            />
          </div>
          <div>
            <label htmlFor="setup-code" className="block text-sm font-medium">
              {t("code")}
            </label>
            <input
              id="setup-code"
              className="field mt-1.5"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby="setup-code-hint"
              required
            />
            <p id="setup-code-hint" className="mt-1.5 text-sm text-text-muted">
              {t("codeHint")}
            </p>
          </div>
          <button
            type="submit"
            className="inline-flex h-12 w-full items-center justify-center rounded-full bg-accent font-semibold text-on-accent disabled:opacity-50"
            disabled={setup.isPending}
          >
            {t("submit")}
          </button>
        </form>
        {setup.isError && (
          <p className="mt-4 text-sm text-danger" role="alert">
            {errorMessage(setup.error, locale)}
          </p>
        )}
    </AuthLayout>
  );
}