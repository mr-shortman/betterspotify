import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Outlet } from "react-router";
import { useMe } from "../auth/useMe";
import { useServerEvents } from "../events/useServerEvents";
import { usePasteImport } from "../import/usePasteImport";
import { useConnection, useConnectionMonitor } from "../lib/connection";
import { registrationQuery, useDeviceName } from "../lib/device";
import { OfflineToasts } from "../offline/OfflineToasts";
import { useOfflineSync } from "../offline/sync";
import { DeviceMenu } from "../player/DeviceMenu";
import { useAudioEngine } from "../player/engine";
import { FullscreenPlayer } from "../player/FullscreenPlayer";
import { usePlayHistory } from "../player/history";
import { useMediaSession } from "../player/mediaSession";
import { MiniPlayer } from "../player/MiniPlayer";
import { useNormalization } from "../player/normalization";
import { usePlayerPersistence } from "../player/persistence";
import { PlayerBar } from "../player/PlayerBar";
import { PlayerNotices } from "../player/PlayerNotices";
import { usePlayerSync } from "../player/session";
import { useKeyboardShortcuts } from "../player/shortcuts";
import { usePlayer } from "../player/store";
import { StatusBarInset } from "../ui/StatusBarInset";
import { ToastViewport } from "../ui/Toast";
import { MobileTabBar } from "./MobileTabBar";
import { MobileTopBar } from "./MobileTopBar";
import { OfflineBanner } from "./OfflineBanner";
import { Sidebar } from "./Sidebar";

export function AppLayout() {
  const me = useMe();
  const queryClient = useQueryClient();
  const online = useConnection((state) => state.online);
  const wasOnline = useRef(online);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const deviceName = useDeviceName((state) => state.name);
  // The volume only matters at registration; later the active device reports it.
  const registration = useMemo(
    () => registrationQuery(deviceName, usePlayer.getState().volume),
    [deviceName],
  );
  usePlayerSync(me.data?.id ?? null);
  useServerEvents(registration, Boolean(me.data));
  useConnectionMonitor();
  useAudioEngine();
  useMediaSession();
  useKeyboardShortcuts();
  usePasteImport();
  usePlayerPersistence(me.data?.id ?? null);
  usePlayHistory();
  useOfflineSync(me.data?.id ?? null);

  useEffect(() => {
    if (me.data) useNormalization.getState().setEnabled(me.data.normalize_volume);
  }, [me.data]);

  useEffect(() => {
    if (!wasOnline.current && online) void queryClient.invalidateQueries();
    wasOnline.current = online;
  }, [online, queryClient]);
  return (
    <div className="flex h-dvh flex-col pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <StatusBarInset />
      <MobileTopBar />
      <OfflineBanner />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="min-w-0 flex-1 overflow-y-auto pb-[calc(7rem+env(safe-area-inset-bottom))] md:pb-0">
          <Outlet />
        </main>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-30 md:hidden">
        <MiniPlayer onOpen={() => setFullscreenOpen(true)} />
        <MobileTabBar />
      </div>
      <div id="player-bar" className="hidden h-[calc(5rem+env(safe-area-inset-bottom))] shrink-0 border-t border-surface-hover bg-surface-raised pb-[env(safe-area-inset-bottom)] md:block">
        <PlayerBar />
      </div>
      <FullscreenPlayer open={fullscreenOpen} onClose={() => setFullscreenOpen(false)} />
      <DeviceMenu />
      <PlayerNotices />
      <OfflineToasts />
      <ToastViewport />
    </div>
  );
}