import { Outlet } from "react-router";
import { useServerEvents } from "../events/useServerEvents";
import { useAudioEngine } from "../player/engine";
import { useMediaSession } from "../player/mediaSession";
import { PlayerBar } from "../player/PlayerBar";
import { useKeyboardShortcuts } from "../player/shortcuts";
import { ToastViewport } from "../ui/Toast";
import { Sidebar } from "./Sidebar";

export function AppLayout() {
  useServerEvents();
  useAudioEngine();
  useMediaSession();
  useKeyboardShortcuts();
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
