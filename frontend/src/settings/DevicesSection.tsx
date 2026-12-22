/** Settings → Devices (SPEC §6.2): name of this device, speakers of all bridges and the own bridges. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { useLocation } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { deviceId, MAX_DEVICE_NAME, useDeviceName } from "../lib/device";
import { formatRelative } from "../lib/format";
import type { Bridge, BridgeCreated, Device, Output, OutputKind } from "../lib/types";
import { Button, IconButton } from "../ui/Button";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    heading: "Devices",
    deviceName: "Name of this device",
    save: "Save",
    saved: "Saved.",
    known: "My devices",
    knownIntro: "Browsers and apps with your account. One that was not used for 30 days disappears by itself.",
    thisDevice: "This device",
    lastOnline: "Last online {when}",
    removeDevice: "Remove {name}",
    speakers: "Speakers",
    speakersIntro: "Added speakers appear in the device menu of the player.",
    noSpeakers: "No speakers found. A bridge in your home network finds them.",
    add: "Add",
    remove: "Remove",
    addSpeaker: "Add {name}",
    removeSpeaker: "Remove {name}",
    notReachable: "Not reachable",
    group: "Group",
    kind_local: "Local output",
    kind_cast: "Chromecast",
    kind_sonos: "Sonos",
    kind_dlna: "DLNA",
    kind_snapcast: "Snapcast",
    bridges: "Bridges",
    bridgesIntro: "A bridge is a small program at home that plays music on your speakers.",
    bridgeName: "Bridge name",
    defaultBridgeName: "Home",
    addBridge: "Add bridge",
    online: "Online",
    lastSeen: "Last seen {when}",
    neverSeen: "Never connected",
    shared: "Other users may add these speakers",
    rename: "Rename {name}",
    renameTitle: "Rename bridge",
    delete: "Delete {name}",
    deleteTitle: "Delete bridge",
    deleteMessage: "Its speakers disappear from all accounts and the bridge can no longer connect.",
    deleteConfirm: "Delete",
    cancel: "Cancel",
    token: "Token",
    tokenOnce: "Copy it now. It is not shown again.",
    copy: "Copy",
    copied: "Copied.",
    copyFallback: "Press Ctrl+C to copy",
    compose: "compose.bridge.yaml",
    step1: "Choose a Linux computer that is always on at home, for example a Raspberry Pi, and install Docker.",
    step2: "It must reach this server: connect it to the same tailnet with Tailscale.",
    step3: "Get the betterspotify source code there and save this file in its main folder.",
    step4: "Start it: docker compose -f compose.bridge.yaml up -d --build",
    step5: "After a few seconds the bridge is online here. Then add your speakers above.",
  },
  de: {
    heading: "Geräte",
    deviceName: "Name dieses Geräts",
    save: "Speichern",
    saved: "Gespeichert.",
    known: "Meine Geräte",
    knownIntro:
      "Browser und Apps mit deinem Konto. Was 30 Tage nicht benutzt wurde, verschwindet von selbst.",
    thisDevice: "Dieses Gerät",
    lastOnline: "Zuletzt online {when}",
    removeDevice: "{name} entfernen",
    speakers: "Lautsprecher",
    speakersIntro: "Hinzugefügte Lautsprecher erscheinen im Gerätemenü des Players.",
    noSpeakers: "Keine Lautsprecher gefunden. Eine Bridge in deinem Heimnetz findet sie.",
    add: "Hinzufügen",
    remove: "Entfernen",
    addSpeaker: "{name} hinzufügen",
    removeSpeaker: "{name} entfernen",
    notReachable: "Nicht erreichbar",
    group: "Gruppe",
    kind_local: "Lokaler Ausgang",
    kind_cast: "Chromecast",
    kind_sonos: "Sonos",
    kind_dlna: "DLNA",
    kind_snapcast: "Snapcast",
    bridges: "Bridges",
    bridgesIntro: "Eine Bridge ist ein kleines Programm zu Hause, das Musik auf deinen Lautsprechern abspielt.",
    bridgeName: "Name der Bridge",
    defaultBridgeName: "Zuhause",
    addBridge: "Bridge hinzufügen",
    online: "Online",
    lastSeen: "Zuletzt gesehen {when}",
    neverSeen: "Noch nie verbunden",
    shared: "Andere Nutzer dürfen diese Lautsprecher hinzufügen",
    rename: "{name} umbenennen",
    renameTitle: "Bridge umbenennen",
    delete: "{name} löschen",
    deleteTitle: "Bridge löschen",
    deleteMessage:
      "Ihre Lautsprecher verschwinden aus allen Konten und die Bridge kann sich nicht mehr verbinden.",
    deleteConfirm: "Löschen",
    cancel: "Abbrechen",
    token: "Token",
    tokenOnce: "Kopiere ihn jetzt. Er wird nicht noch einmal angezeigt.",
    copy: "Kopieren",
    copied: "Kopiert.",
    copyFallback: "Strg+C zum Kopieren drücken",
    compose: "compose.bridge.yaml",
    step1:
      "Nimm einen Linux-Rechner, der zu Hause immer läuft, zum Beispiel einen Raspberry Pi, und installiere Docker.",
    step2: "Er muss diesen Server erreichen: Verbinde ihn mit Tailscale mit demselben Tailnet.",
    step3: "Hole dort den Quellcode von betterspotify und speichere diese Datei in seinem Hauptordner.",
    step4: "Starte sie: docker compose -f compose.bridge.yaml up -d --build",
    step5: "Nach wenigen Sekunden ist die Bridge hier online. Füge dann oben deine Lautsprecher hinzu.",
  },
});

const STEP_KEYS = ["step1", "step2", "step3", "step4", "step5"] as const;
const KIND_KEYS = {
  local: "kind_local",
  cast: "kind_cast",
  sonos: "kind_sonos",
  dlna: "kind_dlna",
  snapcast: "kind_snapcast",
} as const satisfies Record<OutputKind, string>;

const inputClass = "mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2";

export function composeFile(serverUrl: string, token: string): string {
  return `services:
  bridge:
    build:
      context: .
      dockerfile: docker/bridge.Dockerfile
    image: betterspotify-bridge:latest
    restart: unless-stopped
    network_mode: host
    environment:
      SERVER_URL: ${serverUrl}
      BRIDGE_TOKEN: ${token}
      # Play on the sound card of this computer as well:
      # LOCAL_OUTPUT: default
      # LOCAL_NAME: Stereo
      # Use the speakers of a Snapcast server as well:
      # SNAPSERVER: 192.168.1.10
    # devices:
    #   - /dev/snd
`;
}

export function DevicesSection() {
  const t = useT(messages);
  const { hash } = useLocation();
  const section = useRef<HTMLElement>(null);

  useEffect(() => {
    if (hash === "#devices") section.current?.scrollIntoView?.();
  }, [hash]);

  return (
    <section id="devices" ref={section} className="space-y-6">
      <h2 className="text-lg font-semibold">{t("heading")}</h2>
      <DeviceNameForm />
      <KnownDevices />
      <Speakers />
      <Bridges />
    </section>
  );
}

function DeviceNameForm() {
  const t = useT(messages);
  const current = useDeviceName((state) => state.name);
  const [name, setName] = useState(current);
  const [saved, setSaved] = useState(false);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    useDeviceName.getState().setName(name);
    setName(useDeviceName.getState().name);
    setSaved(true);
  }

  return (
    <form className="flex max-w-sm flex-wrap items-end gap-2" onSubmit={handleSubmit}>
      <div className="min-w-0 flex-1">
        <label htmlFor="settings-device-name" className="block text-sm font-medium">
          {t("deviceName")}
        </label>
        <input
          id="settings-device-name"
          className={inputClass}
          value={name}
          maxLength={MAX_DEVICE_NAME}
          onChange={(event) => {
            setName(event.target.value);
            setSaved(false);
          }}
        />
      </div>
      <Button type="submit" variant="secondary">
        {t("save")}
      </Button>
      {saved && (
        <p className="w-full text-sm text-green-400" role="status">
          {t("saved")}
        </p>
      )}
    </form>
  );
}

function KnownDevices() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const devices = useQuery({
    queryKey: ["devices"],
    queryFn: () => api.get<Device[]>("/api/devices"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/devices/${encodeURIComponent(id)}`),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["devices"] }),
  });
  const clients = (devices.data ?? []).filter((device) => device.kind === "client");
  if (clients.length === 0) return null;

  return (
    <div className="space-y-3">
      <h3 className="font-medium">{t("known")}</h3>
      <p className="text-sm text-text-muted">{t("knownIntro")}</p>
      {remove.isError && (
        <p className="text-sm text-red-400" role="alert">
          {errorMessage(remove.error, locale)}
        </p>
      )}
      <ul className="space-y-2">
        {clients.map((device) => (
          <li
            key={device.id}
            className="flex items-center justify-between gap-3 rounded-lg bg-surface-raised px-4 py-3"
          >
            <div className={`min-w-0 ${device.online ? "" : "opacity-50"}`}>
              <div className="truncate text-sm font-medium">{device.name}</div>
              <div className="truncate text-xs text-text-muted">
                {device.device_id === deviceId
                  ? t("thisDevice")
                  : device.last_seen_at === null
                    ? t("online")
                    : t("lastOnline", { when: formatRelative(device.last_seen_at, locale) })}
              </div>
            </div>
            {!device.online && device.device_id !== deviceId && (
              <Button
                size="sm"
                variant="secondary"
                disabled={remove.isPending}
                aria-label={t("removeDevice", { name: device.name })}
                onClick={() => remove.mutate(device.id)}
              >
                {t("remove")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Speakers() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const outputs = useQuery({
    queryKey: ["outputs"],
    queryFn: () => api.get<Output[]>("/api/outputs"),
  });
  const setAdded = useMutation({
    mutationFn: ({ id, added }: { id: number; added: boolean }) =>
      added ? api.put<void>(`/api/outputs/${id}/added`) : api.delete<void>(`/api/outputs/${id}/added`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["outputs"] });
      void queryClient.invalidateQueries({ queryKey: ["devices"] });
    },
  });

  const byBridge = new Map<number, { name: string; outputs: Output[] }>();
  for (const output of outputs.data ?? []) {
    const group = byBridge.get(output.bridge.id) ?? { name: output.bridge.name, outputs: [] };
    group.outputs.push(output);
    byBridge.set(output.bridge.id, group);
  }

  return (
    <div className="space-y-3">
      <h3 className="font-medium">{t("speakers")}</h3>
      <p className="text-sm text-text-muted">{t("speakersIntro")}</p>
      {outputs.isPending && <Spinner />}
      {outputs.isError && <p className="text-sm text-red-400">{errorMessage(outputs.error, locale)}</p>}
      {setAdded.isError && (
        <p className="text-sm text-red-400" role="alert">
          {errorMessage(setAdded.error, locale)}
        </p>
      )}
      {outputs.data?.length === 0 && <p className="text-sm text-text-muted">{t("noSpeakers")}</p>}
      {[...byBridge].map(([id, group]) => (
        <div key={id}>
          <h4 className="mb-1 text-xs uppercase tracking-wide text-text-muted">{group.name}</h4>
          <ul className="space-y-2">
            {group.outputs.map((output) => (
              <li
                key={output.id}
                className="flex items-center justify-between gap-3 rounded-lg bg-surface-raised px-4 py-3"
              >
                <div className={`min-w-0 ${output.online ? "" : "opacity-50"}`}>
                  <div className="truncate text-sm font-medium">{output.name}</div>
                  <div className="truncate text-xs text-text-muted">
                    {[
                      t(KIND_KEYS[output.kind]),
                      output.model,
                      output.is_group ? t("group") : null,
                      output.online ? null : t("notReachable"),
                    ]
                      .filter((part) => part !== null)
                      .join(" · ")}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={output.added ? "secondary" : "primary"}
                  disabled={setAdded.isPending}
                  aria-label={t(output.added ? "removeSpeaker" : "addSpeaker", { name: output.name })}
                  onClick={() => setAdded.mutate({ id: output.id, added: !output.added })}
                >
                  {output.added ? t("remove") : t("add")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Bridges() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [name, setName] = useState(() => t("defaultBridgeName"));
  const [created, setCreated] = useState<BridgeCreated | null>(null);
  const [renaming, setRenaming] = useState<Bridge | null>(null);
  const [deleting, setDeleting] = useState<Bridge | null>(null);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["bridges"] });
    void queryClient.invalidateQueries({ queryKey: ["outputs"] });
    void queryClient.invalidateQueries({ queryKey: ["devices"] });
  }

  const bridges = useQuery({
    queryKey: ["bridges"],
    queryFn: () => api.get<Bridge[]>("/api/bridges"),
  });
  const addBridge = useMutation({
    mutationFn: (bridgeName: string) => api.post<BridgeCreated>("/api/bridges", { name: bridgeName }),
    onSuccess: (bridge) => {
      setCreated(bridge);
      refresh();
    },
  });
  const patchBridge = useMutation({
    mutationFn: ({ id, ...patch }: { id: number; name?: string; shared?: boolean }) =>
      api.patch<Bridge>(`/api/bridges/${id}`, patch),
    onSuccess: refresh,
  });
  const deleteBridge = useMutation({
    mutationFn: (id: number) => api.delete<void>(`/api/bridges/${id}`),
    onSuccess: (_, id) => {
      setCreated((current) => (current?.id === id ? null : current));
      refresh();
    },
  });
  const failed = [addBridge, patchBridge, deleteBridge].find((request) => request.isError);

  return (
    <div className="space-y-3">
      <h3 className="font-medium">{t("bridges")}</h3>
      <p className="text-sm text-text-muted">{t("bridgesIntro")}</p>
      {failed && (
        <p className="text-sm text-red-400" role="alert">
          {errorMessage(failed.error, locale)}
        </p>
      )}
      {bridges.isError && <p className="text-sm text-red-400">{errorMessage(bridges.error, locale)}</p>}
      <ul className="space-y-2">
        {(bridges.data ?? []).map((bridge) => (
          <li key={bridge.id} className="rounded-lg bg-surface-raised px-4 py-3">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{bridge.name}</div>
                <div className={`text-xs ${bridge.online ? "text-accent" : "text-text-muted"}`}>
                  {bridge.online
                    ? t("online")
                    : bridge.last_seen_at !== null
                      ? t("lastSeen", { when: formatRelative(bridge.last_seen_at, locale) })
                      : t("neverSeen")}
                </div>
              </div>
              <IconButton
                label={t("rename", { name: bridge.name })}
                size="sm"
                onClick={() => setRenaming(bridge)}
              >
                <Pencil size={16} aria-hidden="true" />
              </IconButton>
              <IconButton
                label={t("delete", { name: bridge.name })}
                size="sm"
                onClick={() => setDeleting(bridge)}
              >
                <Trash2 size={16} aria-hidden="true" />
              </IconButton>
            </div>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={bridge.shared}
                disabled={patchBridge.isPending}
                onChange={(event) => patchBridge.mutate({ id: bridge.id, shared: event.target.checked })}
              />
              <span>{t("shared")}</span>
            </label>
          </li>
        ))}
      </ul>

      {created !== null && <BridgeSetup bridge={created} />}

      <form
        className="flex max-w-sm items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) addBridge.mutate(name.trim());
        }}
      >
        <div className="min-w-0 flex-1">
          <label htmlFor="settings-bridge-name" className="block text-sm font-medium">
            {t("bridgeName")}
          </label>
          <input
            id="settings-bridge-name"
            className={inputClass}
            value={name}
            maxLength={50}
            required
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <Button type="submit" variant="primary" disabled={addBridge.isPending}>
          <Plus size={14} aria-hidden="true" />
          {t("addBridge")}
        </Button>
      </form>

      {renaming !== null && (
        <RenameBridgeDialog
          bridge={renaming}
          onRename={(next) => patchBridge.mutate({ id: renaming.id, name: next })}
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
          if (deleting) deleteBridge.mutate(deleting.id);
        }}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}

interface RenameBridgeDialogProps {
  bridge: Bridge;
  onRename: (name: string) => void;
  onClose: () => void;
}

function RenameBridgeDialog({ bridge, onRename, onClose }: RenameBridgeDialogProps) {
  const t = useT(messages);
  const [name, setName] = useState(bridge.name);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    onRename(name.trim());
    onClose();
  }

  return (
    <Dialog open onClose={onClose} title={t("renameTitle")}>
      <form onSubmit={handleSubmit}>
        <label htmlFor="rename-bridge" className="block text-sm font-medium">
          {t("bridgeName")}
        </label>
        <input
          id="rename-bridge"
          className={inputClass}
          value={name}
          maxLength={50}
          required
          onChange={(event) => setName(event.target.value)}
        />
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

/** Token and compose file, shown once after a bridge was added. */
function BridgeSetup({ bridge }: { bridge: BridgeCreated }) {
  const t = useT(messages);
  const [copied, setCopied] = useState<"token" | "compose" | null>(null);
  const [fallback, setFallback] = useState(false);
  const tokenInput = useRef<HTMLInputElement>(null);
  const composeInput = useRef<HTMLTextAreaElement>(null);
  const compose = composeFile(window.location.origin, bridge.token);

  function handleCopy(target: "token" | "compose") {
    setCopied(null);
    setFallback(false);
    const showFallback = () => {
      // Clipboard API unavailable (e.g. insecure origin): select the text so Ctrl+C works.
      (target === "token" ? tokenInput : composeInput).current?.select();
      setFallback(true);
    };
    try {
      void navigator.clipboard
        .writeText(target === "token" ? bridge.token : compose)
        .then(() => setCopied(target))
        .catch(showFallback);
    } catch {
      // navigator.clipboard is undefined on insecure origins: accessing writeText throws synchronously.
      showFallback();
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-surface-hover bg-surface-raised p-4">
      <div>
        <label htmlFor="settings-bridge-token" className="block text-sm font-medium">
          {t("token")}
        </label>
        <div className="mt-1 flex gap-2">
          <input
            id="settings-bridge-token"
            ref={tokenInput}
            readOnly
            className="min-w-0 flex-1 rounded border border-surface-hover bg-surface px-3 py-2 font-mono text-sm"
            value={bridge.token}
            onFocus={(event) => event.target.select()}
          />
          <Button variant="secondary" onClick={() => handleCopy("token")}>
            <Copy size={14} aria-hidden="true" />
            {t("copy")}
          </Button>
        </div>
        <p className="mt-1 text-sm text-text-muted">{t("tokenOnce")}</p>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-text-muted">
        {STEP_KEYS.map((key) => (
          <li key={key}>{t(key)}</li>
        ))}
      </ol>
      <div>
        <div className="flex items-end justify-between gap-2">
          <label htmlFor="settings-bridge-compose" className="block text-sm font-medium">
            {t("compose")}
          </label>
          <Button size="sm" variant="secondary" onClick={() => handleCopy("compose")}>
            <Copy size={14} aria-hidden="true" />
            {t("copy")}
          </Button>
        </div>
        <textarea
          id="settings-bridge-compose"
          ref={composeInput}
          readOnly
          rows={compose.split("\n").length}
          className="mt-1 w-full resize-none overflow-x-auto whitespace-pre rounded border border-surface-hover bg-surface px-3 py-2 font-mono text-xs"
          value={compose}
        />
      </div>
      {copied !== null && (
        <p className="text-sm text-green-400" role="status">
          {t("copied")}
        </p>
      )}
      {fallback && (
        <p className="text-sm text-text-muted" role="status">
          {t("copyFallback")}
        </p>
      )}
    </div>
  );
}
