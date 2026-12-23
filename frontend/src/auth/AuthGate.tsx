/** Gate for all protected routes: setup redirect, login redirect and user preferences. */
import { useEffect } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { useConnection } from "../lib/connection";
import { switchOfflineMode } from "../offline/mode";
import { Button } from "../ui/Button";
import { useAppearance } from "../theme/appearance";
import { useAuthStatus, useMe } from "./useMe";

const messages = defineMessages({
  en: { tryAgain: "Try again", offlineMode: "Offline mode is on.", switchOff: "Switch off" },
  de: { tryAgain: "Erneut versuchen", offlineMode: "Der Offlinemodus ist an.", switchOff: "Ausschalten" },
});

export function AuthGate() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const location = useLocation();
  const status = useAuthStatus();
  const me = useMe();
  const offlineMode = useConnection((state) => state.offlineMode);
  useAppearance(me.data);

  useEffect(() => {
    const user = me.data;
    if (!user) return;
    if (user.locale !== null) useLocale.getState().setLocale(user.locale);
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
        <p className="text-sm text-text-muted">{offlineMode ? t("offlineMode") : errorMessage("offline", locale)}</p>
        <Button
          variant="primary"
          onClick={() => {
            void switchOfflineMode(false).then(() => {
              void me.refetch();
              void status.refetch();
            });
          }}
        >
          {offlineMode ? t("switchOff") : t("tryAgain")}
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