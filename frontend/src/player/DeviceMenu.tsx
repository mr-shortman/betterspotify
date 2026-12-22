/** Device menu (SPEC §6.1): popover above the player bar, bottom sheet on phones. */
import { useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Cast,
  Laptop,
  MonitorSpeaker,
  Settings,
  Smartphone,
  Speaker,
  Tablet,
  Volume2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { clientId, deviceId, deviceType } from "../lib/device";
import { formatRelative } from "../lib/format";
import type { Device, Target } from "../lib/types";
import { IconButton } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { useDeviceMenu } from "./deviceMenuStore";
import { playerSync } from "./session";
import { VolumeSlider } from "./sliders";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: {
    title: "Devices",
    close: "Close devices",
    active: "Current device",
    choose: "Play on another device",
    thisDevice: "This device",
    notReachable: "Not reachable",
    lastOnline: "Last online {when}",
    connecting: "Connecting…",
    group: "Group",
    noOthers: "No other device is online.",
    setup: "Set up speakers",
    volume: "Volume of {name}",
  },
  de: {
    title: "Geräte",
    close: "Geräte schließen",
    active: "Aktuelles Gerät",
    choose: "Auf anderem Gerät abspielen",
    thisDevice: "Dieses Gerät",
    notReachable: "Nicht erreichbar",
    lastOnline: "Zuletzt online {when}",
    connecting: "Wird verbunden …",
    group: "Gruppe",
    noOthers: "Kein anderes Gerät ist online.",
    setup: "Lautsprecher einrichten",
    volume: "Lautstärke von {name}",
  },
});

const ICONS: Record<Target["type"], LucideIcon> = {
  desktop: Laptop,
  phone: Smartphone,
  tablet: Tablet,
  player: MonitorSpeaker,
  cast: Cast,
  sonos: Speaker,
  dlna: Speaker,
  snapcast: Speaker,
};

interface DeviceRowProps {
  type: Target["type"];
  name: string;
  hint?: string;
  disabled?: boolean;
  onSelect: () => void;
}

function DeviceRow({ type, name, hint, disabled = false, onSelect }: DeviceRowProps) {
  const Icon = ICONS[type];
  return (
    <li>
      <button
        type="button"
        disabled={disabled}
        onClick={onSelect}
        className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
      >
        <Icon size={18} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{name}</span>
          {hint !== undefined && <span className="block text-xs text-text-muted">{hint}</span>}
        </span>
      </button>
    </li>
  );
}

function ActiveDevice({ type, name, children }: { type: Target["type"]; name: string; children: ReactNode }) {
  const Icon = ICONS[type];
  return (
    <div className="rounded-md bg-surface-hover px-3 py-2.5">
      <div className="flex items-center gap-3 text-sm font-medium text-accent">
        <Icon size={18} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 truncate">{name}</span>
      </div>
      {children}
    </div>
  );
}

export function DeviceMenu() {
  const open = useDeviceMenu((state) => state.open);
  return open ? <OpenDeviceMenu /> : null;
}

function OpenDeviceMenu() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const setOpen = useDeviceMenu((state) => state.setOpen);
  const target = usePlayer((state) => state.target);
  const pending = usePlayer((state) => state.pendingTarget);
  const showToast = useToast((state) => state.show);
  const panel = useRef<HTMLDivElement>(null);
  const devices = useQuery({
    queryKey: ["devices"],
    queryFn: () => api.get<Device[]>("/api/devices"),
    staleTime: 0,
  });

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      setOpen(false);
    }
    // In the capture phase, so that Escape does not close the full-screen player as well.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      previousFocus?.focus();
    };
  }, [setOpen]);

  function choose(kind: Target["kind"], id: string) {
    setOpen(false);
    playerSync.transfer({ kind, id }).catch((error: unknown) => showToast(errorMessage(error, locale)));
  }

  const here = target?.kind === "client" && target.id === clientId;
  const others = (devices.data ?? []).filter(
    (device) =>
      !(device.kind === target?.kind && device.id === target.id) &&
      !(device.kind === "client" && (device.id === clientId || device.device_id === deviceId)) &&
      // The active device for the short time in which it lost its connection.
      !(device.kind === "client" && !device.online && device.device_id === target?.device_id),
  );

  function hint(device: Device): string | undefined {
    if (device.kind === pending?.kind && device.id === pending.id) return t("connecting");
    if (device.last_seen_at !== null && !device.online) {
      return t("lastOnline", { when: formatRelative(device.last_seen_at, locale) });
    }
    if (!device.online) return t("notReachable");
    return device.is_group ? t("group") : undefined;
  }
  const activeName = target === null || here ? t("thisDevice") : target.name;

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/60 md:bg-transparent"
        aria-hidden="true"
        onClick={() => setOpen(false)}
      />
      <div
        ref={panel}
        role="dialog"
        aria-label={t("title")}
        tabIndex={-1}
        className="fixed inset-x-0 bottom-0 z-50 max-h-[80vh] overflow-y-auto rounded-t-2xl border border-surface-hover bg-surface-raised p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl outline-none md:inset-x-auto md:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] md:right-4 md:w-80 md:rounded-lg md:pb-4"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">{t("title")}</h2>
          <IconButton label={t("close")} size="sm" onClick={() => setOpen(false)}>
            <X size={16} aria-hidden="true" />
          </IconButton>
        </div>

        <section aria-label={t("active")}>
          <ActiveDevice type={target?.type ?? deviceType()} name={activeName}>
            <div className="mt-2 flex items-center gap-2 text-text-muted">
              <Volume2 size={16} aria-hidden="true" className="shrink-0" />
              <VolumeSlider label={t("volume", { name: activeName })} className="w-full" />
            </div>
          </ActiveDevice>
        </section>

        <section className="mt-4">
          <h3 className="px-3 text-xs uppercase tracking-wide text-text-muted">{t("choose")}</h3>
          {devices.isError && (
            <p className="px-3 py-2 text-sm text-red-400">{errorMessage(devices.error, locale)}</p>
          )}
          <ul className="mt-1">
            {target !== null && !here && (
              <DeviceRow
                type={deviceType()}
                name={t("thisDevice")}
                onSelect={() => choose("client", clientId)}
              />
            )}
            {others.map((device) => (
              <DeviceRow
                key={`${device.kind}-${device.id}`}
                type={device.type}
                name={device.name}
                hint={hint(device)}
                disabled={!device.online}
                onSelect={() => choose(device.kind, device.id)}
              />
            ))}
          </ul>
          {devices.data && others.length === 0 && (
            <p className="px-3 py-2 text-sm text-text-muted">{t("noOthers")}</p>
          )}
        </section>

        <Link
          to="/settings#devices"
          onClick={() => setOpen(false)}
          className="mt-2 flex items-center gap-3 rounded-md border-t border-surface-hover px-3 py-2.5 text-sm text-text-muted hover:text-text"
        >
          <Settings size={18} aria-hidden="true" />
          {t("setup")}
        </Link>
      </div>
    </>
  );
}
