/** What the song sounds like in words, from an analyzer or a user (GET and PUT /api/tracks/{id}/analysis). */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { TrackAnalysis } from "../lib/types";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import type { EditFormProps } from "./editForm";
import { useDescribeTrack } from "./mutations";

const messages = defineMessages({
  en: {
    description: "Description",
    written: "An analyzer listened to the song and wrote this. It can be wrong, so correct it if you like.",
    edited: "This text was written by hand. It counts instead of what an analyzer writes.",
    none: "The sound has been analyzed, but there is no description yet. You can write one yourself.",
    notAnalyzed: "This song has not been analyzed yet. You can already write a description yourself.",
    use: "The search by sound and “Sounds similar” compare this text. Everyone who sees the song sees it.",
    usePrivate: "The search by sound and “Sounds similar” compare this text. Only you see it.",
    example: "Genre: Indie pop\nMood: Dreamy, a little sad\nFits: Driving at night",
    restore: "Restore",
    cancel: "Cancel",
    save: "Save",
    saved: "Description changed: {title}",
    restored: "The description of the analyzer is back: {title}",
    removed: "Description removed: {title}",
  },
  de: {
    description: "Beschreibung",
    written: "Ein Analyzer hat den Song angehört und das geschrieben. Es kann falsch sein, korrigiere es also gern.",
    edited: "Dieser Text wurde von Hand geschrieben. Er zählt anstelle dessen, was ein Analyzer schreibt.",
    none: "Der Klang ist analysiert, aber es gibt noch keine Beschreibung. Du kannst selbst eine schreiben.",
    notAnalyzed: "Dieser Song wurde noch nicht analysiert. Du kannst trotzdem schon selbst eine Beschreibung schreiben.",
    use: "Die Klangsuche und „Klingt ähnlich“ vergleichen diesen Text. Alle, die den Song sehen, sehen auch ihn.",
    usePrivate: "Die Klangsuche und „Klingt ähnlich“ vergleichen diesen Text. Nur du siehst ihn.",
    example: "Genre: Indie-Pop\nStimmung: Verträumt, etwas traurig\nPasst zu: Nachts Auto fahren",
    restore: "Wiederherstellen",
    cancel: "Abbrechen",
    save: "Speichern",
    saved: "Beschreibung geändert: {title}",
    restored: "Wieder die Beschreibung des Analyzers: {title}",
    removed: "Beschreibung entfernt: {title}",
  },
});

const MAX_LENGTH = 4000;

export function AnalysisForm(props: EditFormProps) {
  const locale = useLocale((state) => state.locale);
  const { track } = props;
  const analysis = useQuery({
    queryKey: ["track", track.id, "analysis"],
    queryFn: () => api.get<TrackAnalysis>(`/api/tracks/${track.id}/analysis`),
  });
  if (analysis.data) return <Description {...props} analysis={analysis.data} />;
  if (analysis.isError) return <p className="text-sm text-danger">{errorMessage(analysis.error, locale)}</p>;
  return <Spinner />;
}

function Description({
  track,
  analysis,
  onClose,
  onSaved,
  onDirty,
}: EditFormProps & { analysis: TrackAnalysis }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const describe = useDescribeTrack();
  // Only what was typed: until then the text follows the server.
  const [typed, setTyped] = useState<string | null>(null);
  const saved = analysis.description ?? "";
  const text = typed ?? saved;
  const changed = text.trim() !== saved;
  useEffect(() => onDirty?.(changed), [changed]);

  const state = analysis.edited
    ? "edited"
    : analysis.description !== null
      ? "written"
      : analysis.analyzed
        ? "none"
        : "notAnalyzed";

  function save(description: string | null) {
    describe.mutate(
      { trackId: track.id, description },
      {
        onSuccess: (result) => {
          const done = result.edited ? "saved" : result.description === null ? "removed" : "restored";
          toast(t(done, { title: track.title }));
          onSaved();
        },
      },
    );
  }

  return (
    <>
      <div className="space-y-3">
        <p className="text-sm text-text-muted">{t(state)}</p>
        <div>
          <label htmlFor="track-description" className="block text-sm font-medium">
            {t("description")}
          </label>
          <textarea
            id="track-description"
            className="field mt-1.5"
            rows={9}
            maxLength={MAX_LENGTH}
            placeholder={t("example")}
            value={text}
            onChange={(event) => setTyped(event.target.value)}
          />
          <p className="mt-1 text-xs text-text-muted">{t(track.private ? "usePrivate" : "use")}</p>
        </div>
        {describe.isError && <p className="text-sm text-danger">{errorMessage(describe.error, locale)}</p>}
      </div>
      <DialogFooter>
        {analysis.edited && analysis.original !== null && (
          <Button className="mr-auto" disabled={describe.isPending} onClick={() => save(null)}>
            {t("restore")}
          </Button>
        )}
        <Button variant="ghost" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button variant="primary" disabled={!changed || describe.isPending} onClick={() => save(text.trim() || null)}>
          {t("save")}
        </Button>
      </DialogFooter>
    </>
  );
}
