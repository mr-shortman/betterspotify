import { useEffect } from "react";
import { Outlet } from "react-router";
import { useMe } from "../auth/useMe";
import { useServerEvents } from "../events/useServerEvents";
import { usePasteImport } from "../import/usePasteImport";
import { useAudioEngine } from "../player/engine";
import { usePlayHistory } from "../player/history";
import { useMediaSession } from "../player/mediaSession";
import { useNormalization } from "../player/normalization";
import { usePlayerPersistence } from "../player/persistence";
import { PlayerBar } from "../player/PlayerBar";
import { useKeyboardShortcuts } from "../player/shortcuts";
import { ToastViewport } from "../ui/Toast";
import { Sidebar } from "./Sidebar";

export function AppLayout() {
  const me = useMe();
  useServerEvents();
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
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="min-w-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
      <div id="player-bar" className="h-20 shrink-0 border-t border-surface-hover bg-surface-raised">
        <PlayerBar />
      </div>
      <ToastViewport />
    </div>
  );
}
