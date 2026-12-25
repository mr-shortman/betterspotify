import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Outlet } from "react-router";
import { useMe } from "../auth/useMe";
import { useDesktopShell } from "../desktop/shell";
import { useServerEvents } from "../events/useServerEvents";
import { useDropImport } from "../import/useDropImport";
import { usePasteImport } from "../import/usePasteImport";
import { useConnection, useConnectionMonitor } from "../lib/connection";
import { registrationQuery, useDeviceName } from "../lib/device";
import { FolderAccessBanner } from "../offline/DownloadPlace";
import { OfflineToasts } from "../offline/OfflineToasts";
import { useOfflineMode } from "../offline/mode";
import { useWaitingChanges } from "../offline/sendChanges";
import { useOfflineSync } from "../offline/sync";
import { useCrossfade } from "../player/crossfade";
import { useAudioEngine } from "../player/engine";
import { FullscreenPlayer } from "../player/FullscreenPlayer";
import { usePlayHistory } from "../player/history";
import { useMediaSession } from "../player/mediaSession";
import { MiniPlayer } from "../player/MiniPlayer";
import { useNormalization } from "../player/normalization";
import { usePlayerPersistence } from "../player/persistence";
import { usePanels } from "../player/panelStore";
import { CalibrationDialog } from "../party/CalibrationDialog";
import { PartyInvitations } from "../party/PartyInvitations";
import { usePartySync } from "../party/sync";
import { PlayerBar } from "../player/PlayerBar";
import { PlayerNotices } from "../player/PlayerNotices";
import { usePlayerSync } from "../player/session";
import { useKeyboardShortcuts } from "../player/shortcuts";
import { SidePanel } from "../player/SidePanel";
import { currentTrack, usePlayer } from "../player/store";
import { StatusBarInset } from "../ui/StatusBarInset";
import { ToastViewport } from "../ui/Toast";
import { MobileTabBar } from "./MobileTabBar";
import { OfflineBanner } from "./OfflineBanner";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { useScrollMemory } from "./useScrollMemory";

export function AppLayout() {
  const me = useMe();
  const queryClient = useQueryClient();
  const online = useConnection((state) => state.online);
  const wasOnline = useRef(online);
  const content = useRef<HTMLElement>(null);
  useScrollMemory(content);
  const deviceName = useDeviceName((state) => state.name);
  // The volume only matters at registration; later the active device reports it.
  const registration = useMemo(
    () => registrationQuery(deviceName, usePlayer.getState().volume),
    [deviceName],
  );
  usePlayerSync(me.data?.id ?? null);
  usePartySync(me.data?.id ?? null);
  useServerEvents(registration, Boolean(me.data));
  useConnectionMonitor();
  useAudioEngine();
  useMediaSession();
  useDesktopShell();
  useKeyboardShortcuts();
  usePasteImport();
  useDropImport();
  usePlayerPersistence(me.data?.id ?? null);
  usePlayHistory(me.data?.id ?? null);
  useWaitingChanges(me.data?.id ?? null);
  useOfflineSync(me.data?.id ?? null);
  useOfflineMode();

  useEffect(() => {
    if (!me.data) return;
    useNormalization.getState().setEnabled(me.data.normalize_volume);
    useCrossfade.getState().setSeconds(me.data.crossfade_s);
  }, [me.data]);

  useEffect(() => {
    if (!wasOnline.current && online) void queryClient.invalidateQueries();
    wasOnline.current = online;
  }, [online, queryClient]);

  // From now on the pages show what is on this device.
  const offlineMode = useConnection((state) => state.offlineMode);
  useEffect(() => {
    if (offlineMode) void queryClient.invalidateQueries();
  }, [offlineMode, queryClient]);

  const hasTrack = usePlayer((state) => currentTrack(state) !== null);
  const fullOpen = usePanels((state) => state.fullOpen);
  const setFullOpen = usePanels((state) => state.setFullOpen);
  const openFull = useCallback(() => setFullOpen(true), [setFullOpen]);
  const closeFull = useCallback(() => setFullOpen(false), [setFullOpen]);

  return (
    <div className="flex h-dvh flex-col bg-canvas pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <StatusBarInset />
      <div className="relative flex min-h-0 flex-1 md:gap-3 md:py-3 md:pr-3">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden md:rounded-3xl md:bg-surface">
          <TopBar />
          <OfflineBanner />
          <FolderAccessBanner />
          <PartyInvitations />
          <main
            ref={content}
            className={`min-h-0 flex-1 overflow-y-auto md:pb-32 ${
              hasTrack ? "pb-[calc(12rem+env(safe-area-inset-bottom))]" : "pb-[calc(7rem+env(safe-area-inset-bottom))]"
            }`}
          >
            <Outlet />
          </main>
        </div>
        <SidePanel />
      </div>
      <div className="pointer-events-none fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-30 flex flex-col gap-2 *:pointer-events-auto md:hidden">
        <MiniPlayer onOpen={openFull} />
        <MobileTabBar />
      </div>
      <div
        id="player-bar"
        className="floating fixed right-[calc(1.5rem+env(safe-area-inset-right))] bottom-[calc(1.5rem+env(safe-area-inset-bottom))] left-[calc(6rem+env(safe-area-inset-left))] z-30 rounded-[1.625rem] max-md:hidden lg:left-[calc(16rem+env(safe-area-inset-left))]"
      >
        <PlayerBar />
      </div>
      <FullscreenPlayer open={fullOpen} onClose={closeFull} />
      <PlayerNotices />
      <CalibrationDialog />
      <OfflineToasts />
      <ToastViewport />
    </div>
  );
}
