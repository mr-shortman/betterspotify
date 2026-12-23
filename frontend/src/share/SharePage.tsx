import { useEffect } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { defineMessages, useT } from "../i18n";
import { extractLink } from "./extractLink";

const messages = defineMessages({
  en: {
    noLink: "No YouTube, Spotify or SoundCloud link found in the shared content.",
    openImport: "Open import",
  },
  de: {
    noLink: "Kein Link von YouTube, Spotify oder SoundCloud im geteilten Inhalt gefunden.",
    openImport: "Import öffnen",
  },
});

export function SharePage() {
  const t = useT(messages);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const found = extractLink({
    url: searchParams.get("url") ?? "",
    text: searchParams.get("text") ?? "",
    title: searchParams.get("title") ?? "",
  });

  useEffect(() => {
    if (!found) return;
    navigate(`/import?url=${encodeURIComponent(found)}`, { replace: true });
  }, [found, navigate]);

  if (found) return null;

  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-4 p-8 text-center">
      <p className="text-text-muted">{t("noLink")}</p>
      <Link to="/import" className="text-sm text-accent hover:underline">
        {t("openImport")}
      </Link>
    </div>
  );
}