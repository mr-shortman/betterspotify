/** Connection to the desktop app, which loads this web app and adds the tray and autostart. */
import { useEffect } from "react";
import { useLocale } from "../i18n";
import { currentTrack, usePlayer } from "../player/store";

export type CdState =
  | { state: "disc"; id: string; seconds: number[] }
  | { state: "empty" | "no_drive" | "no_tools" | "no_access" | "unsupported" };

export interface CdTags {
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  date: string;
  disc: string;
  recordingId: string;
}

/** Reads audio CDs, one song after the other. */
export interface CdDrive {
  getState: () => Promise<CdState>;
  /** The song as a FLAC file. */
  read: (
    disc: string,
    number: number,
    tags: CdTags,
    cover: Uint8Array | null,
  ) => Promise<{ file: Uint8Array<ArrayBuffer> } | { error: "read_failed" | "disc_changed" | "cancelled" | "busy" }>;
  cancel: () => void;
  /** `done` goes from 0 to 1. */
  onProgress: (callback: (number: number, done: number) => void) => () => void;
}

/** Mirror of `desktop/src/preload.cts`. */
export interface DesktopShell {
  getAutostart: () => Promise<boolean>;
  /** Answers with what is really set now. */
  setAutostart: (enabled: boolean) => Promise<boolean>;
  changeServer: () => void;
  /** `ready`: a newer version that is there after the next start. Missing in older shells. */
  getVersion?: () => Promise<{ installed: string; ready: string | null }>;
  /** Starts the app again with the version that is ready. */
  restart?: () => void;
  /** Whether it lets the page keep the downloads in a folder; missing in older ones. */
  canChooseFolder?: boolean;
  /** Missing in older shells and on Windows. */
  cd?: CdDrive;
  /** What the tray shows. */
  setState: (state: {
    locale: string;
    track: { title: string; artist: string } | null;
    isPlaying: boolean;
  }) => void;
  onCommand: (callback: (command: string) => void) => () => void;
}

declare global {
  interface Window {
    homejamDesktop?: DesktopShell;
  }
}

/** Undefined in browsers and in the PWA. */
export function desktopShell(): DesktopShell | undefined {
  return window.homejamDesktop;
}

export function useDesktopShell(): void {
  const locale = useLocale((state) => state.locale);
  const title = usePlayer((state) => currentTrack(state)?.title);
  const artist = usePlayer((state) => currentTrack(state)?.artist.name);
  const isPlaying = usePlayer((state) => state.isPlaying);

  useEffect(() => {
    const track = title === undefined || artist === undefined ? null : { title, artist };
    desktopShell()?.setState({ locale, track, isPlaying });
  }, [locale, title, artist, isPlaying]);

  useEffect(() => {
    const shell = desktopShell();
    if (!shell) return;
    const stopListening = shell.onCommand((command) => {
      const player = usePlayer.getState();
      if (command === "toggle") player.toggle();
      else if (command === "next") player.next();
      else if (command === "previous") player.previous();
    });
    return () => {
      stopListening();
      // Logged out: nothing to control any more.
      shell.setState({ locale: useLocale.getState().locale, track: null, isPlaying: false });
    };
  }, []);
}
