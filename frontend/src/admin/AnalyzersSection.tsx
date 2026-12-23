/** Admin area → analyzers: programs on stronger computers that listen to the songs, and how far they are. */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatRelative } from "../lib/format";
import type { Analyzer, AnalyzerCreated, Analyzers } from "../lib/types";
import { SetupFile } from "../settings/SetupFile";
import { Button, IconButton } from "../ui/Button";
import { ConfirmDialog, Dialog } from "../ui/Dialog";

const messages = defineMessages({
  en: {
    heading: "Sound analysis",
    intro: "An analyzer is a program on a stronger computer that listens to the songs. The search by sound and “Sounds similar” need its results. The computer only has to be on for new songs.",
    sound: "Sound",
    words: "Descriptions",
    progress: "{done} of {total} analyzed",
    failed: "{count} could not be analyzed",
    name: "Analyzer name",
    defaultName: "PC",
    add: "Add analyzer",
    online: "Online",
    lastSeen: "Last seen {when}",
    neverSeen: "Never connected",
    rename: "Rename {name}",
    renameTitle: "Rename analyzer",
    delete: "Remove {name}",
    deleteTitle: "Remove analyzer",
    deleteMessage: "It can no longer connect. What it has analyzed so far stays.",
    deleteConfirm: "Remove",
    cancel: "Cancel",
    save: "Save",
    step1: "Choose a computer with Linux and Docker. With an NVIDIA graphics card with 12 GB the songs also get descriptions, which helps with moods.",
    step2: "Get the betterspotify source code there and save this file in its main folder.",
    step3: "Start it: docker compose -f compose.analyzer.yaml up -d --build",
    step4: "The first start loads several GB of models. After that the analyzer is online here.",
  },
  de: {
    heading: "Klanganalyse",
    intro: "Ein Analyzer ist ein Programm auf einem stärkeren Rechner, das die Songs anhört. Die Klangsuche und „Klingt ähnlich“ brauchen seine Ergebnisse. Der Rechner muss nur für neue Songs an sein.",
    sound: "Klang",
    words: "Beschreibungen",
    progress: "{done} von {total} analysiert",
    failed: "{count} ließen sich nicht analysieren",
    name: "Name des Analyzers",
    defaultName: "PC",
    add: "Analyzer hinzufügen",
    online: "Online",
    lastSeen: "Zuletzt gesehen {when}",
    neverSeen: "Noch nie verbunden",
    rename: "{name} umbenennen",
    renameTitle: "Analyzer umbenennen",
    delete: "{name} entfernen",
    deleteTitle: "Analyzer entfernen",
    deleteMessage: "Er kann sich nicht mehr verbinden. Was er bisher analysiert hat, bleibt.",
    deleteConfirm: "Entfernen",
    cancel: "Abbrechen",
    save: "Speichern",
    step1: "Nimm einen Rechner mit Linux und Docker. Mit einer NVIDIA-Grafikkarte mit 12 GB bekommen die Songs auch Beschreibungen, die bei Stimmungen helfen.",
    step2: "Hole dort den Quellcode von betterspotify und speichere diese Datei in seinem Hauptordner.",
    step3: "Starte sie: docker compose -f compose.analyzer.yaml up -d --build",
    step4: "Der erste Start lädt mehrere GB an Modellen. Danach ist der Analyzer hier online.",
  },
});

const STEP_KEYS = ["step1", "step2", "step3", "step4"] as const;
/** The progress is not sent as events: only this page shows it. */
const REFRESH_MS = 15_000;

export function analyzerComposeFile(serverUrl: string, token: string): string {
  return `services:
  analyzer:
    build:
      context: .
      dockerfile: docker/analyzer.Dockerfile
    image: betterspotify-analyzer:latest
    restart: unless-stopped
    environment:
      SERVER_URL: ${serverUrl}
      ANALYZER_TOKEN: ${token}
      # DEVICE: cuda
      # THREADS: 4
    volumes:
      - analyzer-models:/models
    # For DEVICE: cuda, with the NVIDIA Container Toolkit:
    # deploy:
    #   resources:
    #     reservations:
    #       devices:
    #         - driver: nvidia
    #           count: 1
    #           capabilities: [gpu]
volumes:
  analyzer-models:
`;
}

export function AnalyzersSection() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [name, setName] = useState(() => t("defaultName"));
  const [created, setCreated] = useState<AnalyzerCreated | null>(null);
  const [renaming, setRenaming] = useState<Analyzer | null>(null);
  const [deleting, setDeleting] = useState<Analyzer | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["analyzers"] });

  const state = useQuery({
    queryKey: ["analyzers"],
    queryFn: () => api.get<Analyzers>("/api/analyzers"),
    refetchInterval: REFRESH_MS,
  });
  const add = useMutation({
    mutationFn: (value: string) => api.post<AnalyzerCreated>("/api/analyzers", { name: value }),
    onSuccess: (analyzer) => {
      setCreated(analyzer);
      refresh();
    },
  });
  const rename = useMutation({
    mutationFn: ({ id, value }: { id: number; value: string }) =>
      api.patch<Analyzer>(`/api/analyzers/${id}`, { name: value }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete<void>(`/api/analyzers/${id}`),
    onSuccess: (_, id) => {
      setCreated((current) => (current?.id === id ? null : current));
      refresh();
    },
  });
  const failed = [add, rename, remove].find((request) => request.isError);
  const analyzers = state.data?.analyzers ?? [];
  const progress = (state.data?.progress ?? []).filter((part) => analyzers.length > 0 || part.done > 0);
  const count = (value: number) => value.toLocaleString(locale);

  return (
    <section className="space-y-3">
      <h2>{t("heading")}</h2>
      <p className="text-sm text-text-muted">{t("intro")}</p>
      {(failed ?? (state.isError ? state : undefined)) && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(failed?.error ?? state.error, locale)}
        </p>
      )}
      {progress.length > 0 && (
        <dl className="card space-y-3 text-sm">
          {progress.map((part) => (
            <div key={part.kind}>
              <div className="flex flex-wrap justify-between gap-x-4">
                <dt className="text-text-muted">{t(part.kind)}</dt>
                <dd className="font-medium tabular-nums">
                  {t("progress", { done: count(part.done), total: count(part.total) })}
                </dd>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-hover" aria-hidden="true">
                <div
                  className="h-full rounded-full bg-accent"
                  style={{ width: `${part.total > 0 ? (part.done / part.total) * 100 : 0}%` }}
                />
              </div>
              {part.failed > 0 && (
                <p className="mt-1 text-text-muted">{t("failed", { count: count(part.failed) })}</p>
              )}
            </div>
          ))}
        </dl>
      )}
      <ul className="space-y-2">
        {analyzers.map((analyzer) => (
          <li key={analyzer.id} className="flex items-center gap-2 rounded-2xl bg-surface-raised px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{analyzer.name}</div>
              <div className={`text-xs ${analyzer.online ? "text-accent" : "text-text-muted"}`}>
                {analyzer.online
                  ? t("online")
                  : analyzer.last_seen_at !== null
                    ? t("lastSeen", { when: formatRelative(analyzer.last_seen_at, locale) })
                    : t("neverSeen")}
              </div>
            </div>
            <IconButton label={t("rename", { name: analyzer.name })} size="sm" onClick={() => setRenaming(analyzer)}>
              <Pencil size={16} aria-hidden="true" />
            </IconButton>
            <IconButton label={t("delete", { name: analyzer.name })} size="sm" onClick={() => setDeleting(analyzer)}>
              <Trash2 size={16} aria-hidden="true" />
            </IconButton>
          </li>
        ))}
      </ul>

      {created !== null && (
        <SetupFile
          id="admin-analyzer"
          token={created.token}
          steps={STEP_KEYS.map((key) => t(key))}
          fileName="compose.analyzer.yaml"
          content={analyzerComposeFile(window.location.origin, created.token)}
        />
      )}

      <form
        className="flex max-w-sm items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) add.mutate(name.trim());
        }}
      >
        <NameField id="admin-analyzer-name" value={name} onChange={setName} />
        <Button type="submit" variant="primary" disabled={add.isPending}>
          <Plus size={14} aria-hidden="true" />
          {t("add")}
        </Button>
      </form>

      {renaming !== null && (
        <RenameDialog
          analyzer={renaming}
          onRename={(value) => rename.mutate({ id: renaming.id, value })}
          onClose={() => setRenaming(null)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t("deleteTitle")}
        message={t("deleteMessage")}
        confirmLabel={t("deleteConfirm")}
        danger
        onConfirm={() => {
          if (deleting) remove.mutate(deleting.id);
        }}
        onClose={() => setDeleting(null)}
      />
    </section>
  );
}

function NameField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const t = useT(messages);
  return (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {t("name")}
      </label>
      <input
        id={id}
        className="field mt-1.5"
        value={value}
        maxLength={50}
        required
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

interface RenameDialogProps {
  analyzer: Analyzer;
  onRename: (name: string) => void;
  onClose: () => void;
}

function RenameDialog({ analyzer, onRename, onClose }: RenameDialogProps) {
  const t = useT(messages);
  const [name, setName] = useState(analyzer.name);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    onRename(name.trim());
    onClose();
  }

  return (
    <Dialog open onClose={onClose} title={t("renameTitle")}>
      <form onSubmit={handleSubmit}>
        <NameField id="rename-analyzer" value={name} onChange={setName} />
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary">
            {t("save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
