/** Top of the content (SPEC §6.1): back, the one search field, downloads and the account. On phones the field only
 * stands on the search page; elsewhere the app name takes its place. */
import { ArrowDownToLine, ChevronLeft } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router";
import { useMe } from "../auth/useMe";
import { defineMessages, useT } from "../i18n";
import { useImportActivity } from "../import/useImportActivity";
import { SearchField } from "../search/SearchField";
import { IconButton } from "../ui/Button";
import { Logo } from "../ui/Logo";

const messages = defineMessages({
  en: {
    appName: "betterspotify",
    back: "Back",
    downloads: "Downloads",
    loading: "Downloads, {count} loading",
    attention: "Downloads, needs your attention",
    countLoading: "{count} loading",
    settings: "Settings",
  },
  de: {
    appName: "betterspotify",
    back: "Zurück",
    downloads: "Downloads",
    loading: "Downloads, {count} laden",
    attention: "Downloads, braucht dich",
    countLoading: "{count} laden",
    settings: "Einstellungen",
  },
});

export function TopBar() {
  const t = useT(messages);
  const navigate = useNavigate();
  const { pathname, key } = useLocation();
  const me = useMe();
  const { loading, attention } = useImportActivity();
  const onSearch = pathname === "/search";
  const root = pathname === "/" || onSearch || /^\/library(\/(?!liked)|$)/.test(pathname);
  const phoneHidden = onSearch ? "max-md:hidden" : "";

  function goBack() {
    // "default" is the first page of this visit: there is nothing to go back to.
    if (key === "default") navigate("/");
    else navigate(-1);
  }

  return (
    <header className="flex shrink-0 items-center gap-2 px-4 pt-3.5 pb-2.5 md:gap-3 md:px-6">
      {!root && (
        <IconButton label={t("back")} className="-ml-2" onClick={goBack}>
          <ChevronLeft size={24} aria-hidden="true" />
        </IconButton>
      )}
      <SearchField className={onSearch ? "" : "max-md:hidden"} />
      <div className={`flex min-w-0 flex-1 items-center gap-2 md:hidden ${phoneHidden}`}>
        {root && (
          <>
            <Logo className="h-7 w-7 text-accent" />
            <span className="truncate text-lg font-semibold tracking-tight">{t("appName")}</span>
          </>
        )}
      </div>
      <Link
        to="/import"
        aria-label={loading > 0 ? t("loading", { count: loading }) : attention ? t("attention") : t("downloads")}
        title={t("downloads")}
        className={`chip relative ml-auto min-w-11 justify-center ${phoneHidden}`}
      >
        <ArrowDownToLine size={20} aria-hidden="true" />
        {loading > 0 && (
          <span className="tabular-nums">
            <span className="lg:hidden">{loading}</span>
            <span className="max-lg:hidden">{t("countLoading", { count: loading })}</span>
          </span>
        )}
        {attention && <span aria-hidden="true" className="absolute top-0.5 right-0.5 size-3 rounded-full bg-accent" />}
      </Link>
      <Link
        to="/settings"
        aria-label={t("settings")}
        title={t("settings")}
        className={`chip size-11 justify-center p-0! uppercase ${phoneHidden}`}
      >
        {me.data?.username.slice(0, 1) ?? ""}
      </Link>
    </header>
  );
}
