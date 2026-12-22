/** A YouTube Music artist (SPEC §3.9): all releases, preselected, downloaded with one job. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Link, useParams } from "react-router";
import { useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { YtMusicArtist, YtMusicKind, YtMusicRelease } from "../lib/types";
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
      <div className="p-6">
        <Spinner />
      </div>
    );
  }
  if (artistQuery.isError) {
    return (
      <div className="space-y-3 p-6">
        <p className="text-sm text-red-400">{errorMessage(artistQuery.error, locale)}</p>
        <Link to="/search?source=ytmusic" className="text-sm text-accent hover:underline">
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
  const everything = new Set(
    groups
      .flatMap((group) => group.releases)
      .slice(0, max)
      .map((release) => release.browse_id),
  );
  const selected = chosen ?? everything;

  function toggle(browseId: string) {
    const next = new Set(selected);
    if (!next.delete(browseId)) next.add(browseId);
    setChosen(next);
  }

  function download() {
    importArtist.mutate({ channelId: id, albumIds: [...selected] }, { onSuccess: showStarted });
  }

  return (
    <div className="space-y-6 p-6">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-text-muted">YouTube Music</p>
        <h1 className="truncate text-3xl font-bold">{artist.name}</h1>
        <p className="text-sm text-text-muted">{t("releaseCount", { count: artist.releases.length })}</p>
        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            variant="primary"
            disabled={selected.size === 0 || selected.size > max || importArtist.isPending}
            onClick={download}
          >
            {importArtist.isPending ? <Spinner className="h-4 w-4" /> : <Download size={16} aria-hidden="true" />}
            {t("downloadSelected", { count: selected.size })}
          </Button>
          <Button onClick={() => setChosen(everything)}>{t("selectAll")}</Button>
          <Button onClick={() => setChosen(new Set())}>{t("selectNone")}</Button>
        </div>
        {importArtist.isPending && <p className="text-sm text-text-muted">{t("collecting")}</p>}
        {importArtist.isError && (
          <p className="text-sm text-red-400" role="alert">
            {errorMessage(importArtist.error, locale)}
          </p>
        )}
        <p className="text-xs text-text-muted">{t("artistHint")}</p>
        {artist.releases.length > max && <p className="text-xs text-text-muted">{t("limit", { max })}</p>}
        {artist.truncated && (
          <p className="text-xs text-text-muted">{t("truncated", { count: artist.releases.length })}</p>
        )}
      </header>

      {groups.map((group) => (
        <section key={group.label}>
          <h2 className="mb-2 text-lg font-semibold">{t(group.label)}</h2>
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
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
  release: YtMusicRelease;
  checked: boolean;
  onToggle: () => void;
}

function ReleaseRow({ release, checked, onToggle }: ReleaseRowProps) {
  const t = useT(messages);
  return (
    <li className="flex items-center gap-3 rounded-lg bg-surface-raised p-2">
      <label className="flex shrink-0 cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          className="ml-1 h-4 w-4 accent-accent"
          checked={checked}
          aria-label={t("selectNamed", { title: release.title })}
          onChange={onToggle}
        />
        <Thumbnail url={release.thumbnail_url} className="h-12 w-12 rounded" />
      </label>
      <Link to={`/ytmusic/albums/${release.browse_id}`} className="min-w-0 flex-1 hover:underline">
        <div className="truncate text-sm font-medium">{release.title}</div>
        {release.year !== null && <div className="text-xs text-text-muted">{release.year}</div>}
      </Link>
    </li>
  );
}
