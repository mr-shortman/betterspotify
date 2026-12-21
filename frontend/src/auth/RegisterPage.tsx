/** Register page (SPEC §2, appendix B "Auth"): checks the invite token, then creates the account. */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { clearApiCache } from "../lib/apiCache";
import type { Me } from "../lib/types";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    appName: "betterspotify",
    title: "Create account",
    subtitle: "You were invited — pick a username and password.",
    username: "Username",
    password: "Password",
    repeatPassword: "Repeat password",
    submit: "Register",
    passwordMismatch: "The passwords do not match.",
    passwordTooShort: "The password needs at least 8 characters.",
    invalidInvite: "This invite link is invalid, used or expired.",
    toLogin: "Go to login",
  },
  de: {
    appName: "betterspotify",
    title: "Konto erstellen",
    subtitle: "Du wurdest eingeladen — wähle Benutzername und Passwort.",
    username: "Benutzername",
    password: "Passwort",
    repeatPassword: "Passwort wiederholen",
    submit: "Registrieren",
    passwordMismatch: "Die Passwörter stimmen nicht überein.",
    passwordTooShort: "Das Passwort braucht mindestens 8 Zeichen.",
    invalidInvite: "Dieser Einladungslink ist ungültig, benutzt oder abgelaufen.",
    toLogin: "zur Anmeldung",
  },
});

interface InviteInfo {
  expires_at: string;
}

export function RegisterPage() {
  const t = useT(messages);
  const locale = useLocale((s) => s.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const invite = useQuery({
    queryKey: ["invite", token],
    queryFn: () => api.get<InviteInfo>(`/api/auth/invite/${encodeURIComponent(token)}`),
    enabled: token !== "",
    retry: false,
  });

  const register = useMutation({
    mutationFn: (credentials: { username: string; password: string }) =>
      api.post<Me>(`/api/auth/register?token=${encodeURIComponent(token)}`, credentials),
    onSuccess: async (user) => {
      await clearApiCache();
      queryClient.setQueryData(["me"], user);
      queryClient.setQueryData(["auth-status"], { setup_required: false });
      navigate("/");
    },
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (password !== repeatPassword) {
      setFormError(t("passwordMismatch"));
      return;
    }
    if (password.length < 8) {
      setFormError(t("passwordTooShort"));
      return;
    }
    setFormError(null);
    register.mutate({ username, password });
  }

  const inviteInvalid = token === "" || invite.isError;

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-lg bg-surface-raised p-8">
        <div className="mb-6 flex items-center justify-center gap-2">
          <img src="/icon.svg" alt="" className="h-8 w-8" />
          <span className="text-lg font-bold">{t("appName")}</span>
        </div>
        <h1 className="text-xl font-bold">{t("title")}</h1>

        {inviteInvalid ? (
          <div className="mt-4 space-y-3">
            <p className="text-sm text-red-400" role="alert">
              {invite.isError ? errorMessage(invite.error, locale) : t("invalidInvite")}
            </p>
            <Link to="/login" className="text-sm text-accent hover:underline">
              {t("toLogin")}
            </Link>
          </div>
        ) : invite.isPending ? (
          <div className="mt-6 flex justify-center">
            <Spinner />
          </div>
        ) : (
          <>
            <p className="mt-1 text-sm text-text-muted">{t("subtitle")}</p>
            <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
              <div>
                <label htmlFor="register-username" className="block text-sm font-medium">
                  {t("username")}
                </label>
                <input
                  id="register-username"
                  className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  autoComplete="username"
                  required
                />
              </div>
              <div>
                <label htmlFor="register-password" className="block text-sm font-medium">
                  {t("password")}
                </label>
                <input
                  id="register-password"
                  type="password"
                  className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="new-password"
                  required
                />
              </div>
              <div>
                <label htmlFor="register-repeat-password" className="block text-sm font-medium">
                  {t("repeatPassword")}
                </label>
                <input
                  id="register-repeat-password"
                  type="password"
                  className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2"
                  value={repeatPassword}
                  onChange={(event) => setRepeatPassword(event.target.value)}
                  autoComplete="new-password"
                  required
                />
              </div>
              <button
                type="submit"
                className="w-full rounded bg-accent px-3 py-2 font-medium text-white disabled:opacity-50"
                disabled={register.isPending}
              >
                {t("submit")}
              </button>
            </form>
            {formError !== null && (
              <p className="mt-4 text-sm text-red-400" role="alert">
                {formError}
              </p>
            )}
            {register.isError && (
              <p className="mt-4 text-sm text-red-400" role="alert">
                {errorMessage(register.error, locale)}
              </p>
            )}
          </>
        )}
      </div>
    </main>
  );
}