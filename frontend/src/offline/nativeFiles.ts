/** The downloads of the Android app (SPEC §5.1, §5.6): it keeps the files and also loads them while it is closed. */
import type { Track } from "../lib/types";
import type { DownloadStatus, NativeApp } from "../native/app";
import { useOffline } from "./store";

export function readApp(app: NativeApp) {
  return app.request("offline_read", {});
}

/** `tracks` is everything that should be on the device; the app loads what is missing and says when it has it. */
export function downloadInApp(app: NativeApp, tracks: Track[]): Promise<DownloadStatus> {
  return app.request("offline_download", {
    tracks: tracks.map((track) => ({ id: track.id, youtubeId: track.youtube_id, hasCover: track.has_cover })),
  });
}

/** Keep the store in step with what the app downloads. */
export function followApp(app: NativeApp): () => void {
  const offs = [
    app.on("offline_saved", ({ youtubeId, bytes }) =>
      useOffline.setState((state) => ({
        available: new Set(state.available).add(youtubeId),
        bytes: { ...state.bytes, [youtubeId]: bytes },
      })),
    ),
    app.on("offline_missing", ({ youtubeId }) => useOffline.getState().markMissing(youtubeId)),
    app.on("offline_status", ({ status }) => useOffline.setState({ status })),
    app.on("resume", ({ downloads }) => useOffline.setState({ status: downloads })),
  ];
  return () => offs.forEach((off) => off());
}
