/** Gate for all protected routes: setup redirect, login redirect and user preferences (SPEC §6.1, §6.3). */
import { useEffect } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { useLocale } from "../i18n";
import { useAuthStatus, useMe } from "./useMe";

export function AuthGate() {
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
      <div className="flex h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-text-muted border-t-transparent" />
      </div>
    );
  }
  if (status.data?.setup_required) return <Navigate to="/setup" replace />;
  if (me.data === null) {
    return <Navigate to={"/login?next=" + encodeURIComponent(location.pathname + location.search)} replace />;
  }
  return <Outlet />;
}