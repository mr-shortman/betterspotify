/** Gate for all protected routes: setup redirect, login redirect and user preferences (SPEC §6.1, §6.3). */
import { useEffect } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { Button } from "../ui/Button";
import { useAuthStatus, useMe } from "./useMe";

const messages = defineMessages({
  en: { tryAgain: "Try again" },
  de: { tryAgain: "Erneut versuchen" },
});

export function AuthGate() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const location = useLocation();
  const status = useAuthStatus();
  const me = useMe();

  useEffect(() => {
    const user = me.data;
    if (!user) return;
    if (user.locale !== null) useLocale.getState().setLocale(user.locale);
    document.documentElement.classList.toggle("light", user.theme === "light");
    document.documentElement.classList.toggle("dark", user.theme === "dark");
  }, [me.data]);

  if (status.isPending || me.isPending) {
    return (
      <div className="flex h-dvh items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-text-muted border-t-transparent" />
      </div>
    );
  }
  if (!me.data && me.isError) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 p-4">
        <p className="text-sm text-text-muted">{errorMessage("offline", locale)}</p>
        <Button
          variant="primary"
          onClick={() => {
            void me.refetch();
            void status.refetch();
          }}
        >
          {t("tryAgain")}
        </Button>
      </div>
    );
  }
  if (status.data?.setup_required) return <Navigate to="/setup" replace />;
  if (me.data === null) {
    return <Navigate to={"/login?next=" + encodeURIComponent(location.pathname + location.search)} replace />;
  }
  return <Outlet />;
}