import { useEffect, useState } from "react";
import { Outlet } from "react-router";
import { useMe } from "../auth/useMe";
import { useServerEvents } from "../events/useServerEvents";
import { usePasteImport } from "../import/usePasteImport";
import { useConnectionMonitor } from "../lib/connection";
import { useAudioEngine } from "../player/engine";
import { FullscreenPlayer } from "../player/FullscreenPlayer";
import { usePlayHistory } from "../player/history";
import { useMediaSession } from "../player/mediaSession";
import { MiniPlayer } from "../player/MiniPlayer";
import { useNormalization } from "../player/normalization";
import { usePlayerPersistence } from "../player/persistence";
import { PlayerBar } from "../player/PlayerBar";
import { useKeyboardShortcuts } from "../player/shortcuts";
import { ToastViewport } from "../ui/Toast";
import { MobileTabBar } from "./MobileTabBar";
import { MobileTopBar } from "./MobileTopBar";
import { OfflineBanner } from "./OfflineBanner";
import { Sidebar } from "./Sidebar";

export function AppLayout() {
  const me = useMe();
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  useServerEvents();
  useConnectionMonitor();
  useAudioEngine();
  useMediaSession();
  useKeyboardShortcuts();
  usePasteImport();
  usePlayerPersistence(me.data?.id ?? null);
  usePlayHistory();

  useEffect(() => {
    if (me.data) useNormalization.getState().setEnabled(me.data.normalize_volume);
  }, [me.data]);
  return (
    <div className="flex h-screen flex-col">
      <MobileTopBar />
      <OfflineBanner />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="min-w-0 flex-1 overflow-y-auto pb-28 md:pb-0">
          <Outlet />
        </main>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-30 md:hidden">
        <MiniPlayer onOpen={() => setFullscreenOpen(true)} />
        <MobileTabBar />
      </div>
      <div id="player-bar" className="hidden h-20 shrink-0 border-t border-surface-hover bg-surface-raised md:block">
        <PlayerBar />
      </div>
      <FullscreenPlayer open={fullscreenOpen} onClose={() => setFullscreenOpen(false)} />
      <ToastViewport />
    </div>
  );
}