import { useEffect } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { defineMessages, useT } from "../i18n";
import { extractYoutubeUrl } from "./extractYoutubeUrl";

const messages = defineMessages({
  en: {
    noLink: "No YouTube link found in the shared content.",
    openImport: "Open import",
  },
  de: {
    noLink: "Kein YouTube-Link im geteilten Inhalt gefunden.",
    openImport: "Import öffnen",
  },
});

export function SharePage() {
  const t = useT(messages);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const found = extractYoutubeUrl({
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
    <div className="flex h-screen flex-col items-center justify-center gap-4 p-8 text-center">
      <p className="text-text-muted">{t("noLink")}</p>
      <Link to="/import" className="text-sm text-accent hover:underline">
        {t("openImport")}
      </Link>
    </div>
  );
}