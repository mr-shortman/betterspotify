/** A YouTube Music artist: all releases, preselected, downloaded with one job. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownToLine, Check } from "lucide-react";
import { Link, useParams } from "react-router";
import { useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { PrivateSwitch } from "../import/PrivateSwitch";
import { api } from "../lib/api";
import type { YtMusicArtist, YtMusicArtistRelease, YtMusicKind } from "../lib/types";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { messages } from "./messages";
import { useImportArtist } from "./mutations";
import { Thumbnail } from "./Thumbnail";
import { useImportToast } from "./useImportToast";
import { YTMUSIC_STALE_MS } from "./YtMusicResults";

const GROUPS = [
  { kind: "album", label: "albums" },
  { kind: "ep", label: "eps" },
  { kind: "single", label: "singles" },
] as const satisfies ReadonlyArray<{ kind: YtMusicKind; label: string }>;

export function YtMusicArtistPage() {
  const { id = "" } = useParams<{ id: string }>();
  return <ArtistView key={id} id={id} />;
}

function ArtistView({ id }: { id: string }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const showStarted = useImportToast();
  const importArtist = useImportArtist();
  /** null: the user changed nothing yet, so the default selection applies. */
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  const artistQuery = useQuery({
    queryKey: ["ytmusic", "artist", id],
    queryFn: () => api.get<YtMusicArtist>(`/api/ytmusic/artists/${encodeURIComponent(id)}`),
    staleTime: YTMUSIC_STALE_MS,
  });

  if (artistQuery.isPending) {
    return (
      <div className="page">
        <Spinner />
      </div>
    );
  }
  if (artistQuery.isError) {
    return (
      <div className="page">
        <p className="text-sm text-danger">{errorMessage(artistQuery.error, locale)}</p>
        <Link to="/search" className="text-sm text-accent hover:underline">
          {t("backToSearch")}
        </Link>
      </div>
    );
  }

  const artist = artistQuery.data;
  const max = artist.max_import_releases;
  const groups = GROUPS.map(({ kind, label }) => ({
    label,
    releases: artist.releases.filter((release) => release.kind === kind),
  })).filter((group) => group.releases.length > 0);
  const missing = groups
    .flatMap((group) => group.releases)
    .filter((release) => release.imported !== "all")
    .map((release) => release.browse_id);
  const complete = missing.length === 0 && artist.releases.length > 0;
  const everything = new Set(missing.slice(0, max));
  const selected = chosen === null ? everything : new Set(missing.filter((id) => chosen.has(id)));

  function toggle(browseId: string) {
    const next = new Set(selected);
    if (!next.delete(browseId)) next.add(browseId);
    setChosen(next);
  }

  function download() {
    importArtist.mutate({ channelId: id, albumIds: [...selected] }, { onSuccess: showStarted });
  }

  return (
    <div className="page">
      <header className="hero space-y-2 rounded-3xl p-5 md:p-6">
        <p className="text-text-muted">YouTube Music</p>
        <h1 className="wrap-anywhere">{artist.name}</h1>
        <p className="text-sm text-text-muted">{t("releaseCount", { count: artist.releases.length })}</p>
        {complete ? (
          <p className="flex items-center gap-2 pt-2 font-semibold">
            <Check size={20} className="text-accent" aria-hidden="true" />
            {t("artistComplete")}
          </p>
        ) : (
        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            variant="primary"
            size="lg"
            disabled={selected.size === 0 || selected.size > max || importArtist.isPending}
            onClick={download}
          >
            {importArtist.isPending ? <Spinner className="h-4 w-4" /> : <ArrowDownToLine size={20} aria-hidden="true" />}
            {t("downloadSelected", { count: selected.size })}
          </Button>
          <PrivateSwitch />
          <Button variant="tonal" onClick={() => setChosen(everything)}>{t("selectAll")}</Button>
          <Button variant="tonal" onClick={() => setChosen(new Set())}>{t("selectNone")}</Button>
        </div>
        )}
        {importArtist.isPending && <p className="text-sm text-text-muted">{t("collecting")}</p>}
        {importArtist.isError && (
          <p className="text-sm text-danger" role="alert">
            {errorMessage(importArtist.error, locale)}
          </p>
        )}
        {!complete && <p className="text-sm text-text-muted">{t("artistHint")}</p>}
        {missing.length > max && <p className="text-sm text-text-muted">{t("limit", { max })}</p>}
        {artist.truncated && (
          <p className="text-sm text-text-muted">{t("truncated", { count: artist.releases.length })}</p>
        )}
      </header>

      {groups.map((group) => (
        <section key={group.label}>
          <h2 className="mb-2">{t(group.label)}</h2>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {group.releases.map((release) => (
              <ReleaseRow
                key={release.browse_id}
                release={release}
                checked={selected.has(release.browse_id)}
                onToggle={() => toggle(release.browse_id)}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

interface ReleaseRowProps {
  release: YtMusicArtistRelease;
  checked: boolean;
  onToggle: () => void;
}

function ReleaseRow({ release, checked, onToggle }: ReleaseRowProps) {
  const t = useT(messages);
  const cover = <Thumbnail url={release.thumbnail_url} className="size-12 rounded-xl" />;
  const imported = release.imported === "all";
  const details = [
    release.year,
    imported ? t("inLibrary") : release.imported === "some" ? t("partlyInLibrary") : null,
  ].filter((part) => part !== null);
  return (
    <li className="flex items-center gap-3 rounded-2xl bg-surface-raised p-2">
      {imported ? (
        <div className="flex shrink-0 items-center gap-3">
          <Check size={20} className="ml-2 text-accent" aria-hidden="true" />
          {cover}
        </div>
      ) : (
        <label className="flex shrink-0 cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            className="ml-2 size-5"
            checked={checked}
            aria-label={t("selectNamed", { title: release.title })}
            onChange={onToggle}
          />
          {cover}
        </label>
      )}
      <Link to={`/ytmusic/albums/${release.browse_id}`} className="min-w-0 flex-1 hover:underline">
        <div className="truncate font-semibold">{release.title}</div>
        {details.length > 0 && <div className="truncate text-sm text-text-muted">{details.join(" · ")}</div>}
      </Link>
    </li>
  );
}
