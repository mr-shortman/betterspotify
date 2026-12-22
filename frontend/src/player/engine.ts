import { useEffect } from "react";
import { checkConnection, useConnection } from "../lib/connection";
import { isIos } from "../lib/platform";
import { isPlayable, nextPlayable, sourceUrl } from "../offline/playable";
import { useOffline } from "../offline/store";
import { effectiveVolume, useNormalization } from "./normalization";
import { createNativeEngine } from "./nativeEngine";
import type { PlayerStoreState } from "./store";
import { playerSync } from "./session";
import { automatically, currentTrack, usePlayer } from "./store";

type AudioFactory = () => HTMLAudioElement;
type Unsubscribe = () => void;

export class AudioEngine {
  private current: HTMLAudioElement;
  private preload: HTMLAudioElement | null;
  private readonly singleElement: boolean;
  private unsubscribe: Unsubscribe | null = null;
  private unsubscribeNormalization: Unsubscribe | null = null;
  private unsubscribeConnection: Unsubscribe | null = null;
  private started = false;
  private syncing = false;
  private lastTrackId: number | null = null;
  private lastPlaying = false;
  private preloadRequestedFor: string | null = null;
  private restoredSeekFor: number | null = null;
  private needsReload = false;
  private resumeAtMs: number | null = null;
  private errorCount = 0;
  private trackChangePending = false;
  private silenced = false;

  constructor(
    createAudio: AudioFactory = () => new Audio(),
    options: { singleElement: boolean } = { singleElement: isIos() },
  ) {
    this.singleElement = options.singleElement;
    this.current = createAudio();
    this.preload = this.singleElement ? null : createAudio();
    this.current.preload = "auto";
    if (this.preload) this.preload.preload = "auto";
  }

  private elements(): HTMLAudioElement[] {
    return this.preload ? [this.current, this.preload] : [this.current];
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const element of this.elements()) {
      element.addEventListener("timeupdate", this.handleTimeUpdate);
      element.addEventListener("loadedmetadata", this.handleMetadata);
      element.addEventListener("durationchange", this.handleMetadata);
      element.addEventListener("ended", this.handleEnded);
      element.addEventListener("error", this.handleError);
      element.addEventListener("waiting", this.handleWaiting);
      element.addEventListener("pause", this.handlePause);
      element.addEventListener("playing", this.handlePlaying);
    }
    this.unsubscribe = usePlayer.subscribe((state) => this.sync(state));
    this.unsubscribeNormalization = useNormalization.subscribe((settings) =>
      this.applyVolume(settings.enabled),
    );
    this.unsubscribeConnection = useConnection.subscribe((state, previous) => {
      if (this.started && !previous.online && state.online) this.handleOnline();
    });
    this.sync(usePlayer.getState());
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeNormalization?.();
    this.unsubscribeNormalization = null;
    this.unsubscribeConnection?.();
    this.unsubscribeConnection = null;
    for (const element of this.elements()) {
      element.removeEventListener("timeupdate", this.handleTimeUpdate);
      element.removeEventListener("loadedmetadata", this.handleMetadata);
      element.removeEventListener("durationchange", this.handleMetadata);
      element.removeEventListener("ended", this.handleEnded);
      element.removeEventListener("error", this.handleError);
      element.removeEventListener("waiting", this.handleWaiting);
      element.removeEventListener("pause", this.handlePause);
      element.removeEventListener("playing", this.handlePlaying);
      element.pause();
    }
  }

  private sync(state: PlayerStoreState): void {
    if (!this.started || this.syncing) return;
    this.syncing = true;
    try {
      if (state.role === "remote") {
        this.beSilent(state);
        return;
      }
      this.silenced = false;
      const track = currentTrack(state);
      const url = track ? sourceUrl(track) : null;
      const trackId = track ? track.id : null;
      const trackChanged = trackId !== this.lastTrackId;

      if (trackChanged) {
        this.lastTrackId = trackId;
        this.needsReload = false;
        this.resumeAtMs = null;
        this.preloadRequestedFor = null;
        this.restoredSeekFor = null;
        this.trackChangePending = false;
        if (state.waitingForNetwork) usePlayer.setState({ waitingForNetwork: false });
        if (url === null) {
          this.current.pause();
        } else if (this.preload?.src.endsWith(url)) {
          const oldCurrent = this.current;
          this.current = this.preload;
          this.preload = oldCurrent;
          oldCurrent.pause();
          this.current.currentTime = 0;
        } else {
          this.current.src = url;
          this.current.currentTime = 0;
          this.trackChangePending = true;
        }
      }

      this.applyVolume(useNormalization.getState().enabled);

      const playingChanged = state.isPlaying !== this.lastPlaying;
      if (url !== null && state.isPlaying && (trackChanged || playingChanged)) {
        this.startPlay();
      } else if ((!state.isPlaying || url === null) && (trackChanged || playingChanged)) {
        this.current.pause();
      }
      this.lastPlaying = state.isPlaying;

      if (state.seekRequest !== null) {
        if (this.resumeAtMs !== null) {
          this.resumeAtMs = state.seekRequest;
        } else {
          this.current.currentTime = state.seekRequest / 1000;
        }
        usePlayer.getState().consumeSeek();
      }
    } finally {
      this.syncing = false;
    }
  }

  /** Another device makes the sound: keep the element, but paused. */
  private beSilent(state: PlayerStoreState): void {
    if (!this.silenced) {
      this.silenced = true;
      this.current.pause();
      this.trackChangePending = false;
      this.lastPlaying = false;
    }
    if (state.seekRequest !== null) usePlayer.getState().consumeSeek();
  }

  /** Events of the spare element, and of any element while another device plays, mean nothing. */
  private ignores(event: Event): boolean {
    return event.currentTarget !== this.current || usePlayer.getState().role === "remote";
  }

  /** Set `audio.volume` to the normalized volume; reacts to volume, track and setting changes. */
  private applyVolume(enabled: boolean): void {
    const state = usePlayer.getState();
    const track = currentTrack(state);
    this.current.volume = effectiveVolume(state.volume, track ? track.gain_db : null, enabled);
  }

  private startPlay(): void {
    if (this.needsReload) {
      this.reload();
      return;
    }
    const result = this.current.play();
    if (result && typeof result.catch === "function") {
      void result.catch((error: unknown) => {
        const name =
          error && typeof error === "object" && "name" in error
            ? (error as { name?: unknown }).name
            : null;
        if (name === "AbortError" || name === "NotSupportedError") return;
        if (usePlayer.getState().role === "remote") return;
        if (name === "NotAllowedError") void playerSync.playBlocked();
        else usePlayer.getState().pause();
      });
    }
  }

  private reload(): void {
    const state = usePlayer.getState();
    const track = currentTrack(state);
    if (!track) return;
    this.resumeAtMs = state.positionMs;
    this.needsReload = false;
    if (state.waitingForNetwork) usePlayer.setState({ waitingForNetwork: false });
    this.current.src = sourceUrl(track);
    this.current.currentTime = 0;
    if (state.isPlaying) this.startPlay();
  }

  private handleOnline(): void {
    const state = usePlayer.getState();
    if (!state.isPlaying || state.role === "remote") return;
    if (this.needsReload || this.current.readyState < 3) this.reload();
  }

  private maybePreload(): void {
    if (!this.preload) return;
    const state = usePlayer.getState();
    const next = nextPlayable(state);
    if (next === null) return;
    const nextTrack = state.queue[next];
    if (!nextTrack) return;
    const url = sourceUrl(nextTrack);
    if (this.preloadRequestedFor === url) return;
    this.preloadRequestedFor = url;
    if (!this.preload.src.endsWith(url)) this.preload.src = url;
  }

  private handleTimeUpdate = (event: Event): void => {
    if (this.ignores(event)) return;
    const audio = this.current;
    // A trailing event on an ended element, or stale values at the end of the previous
    // track, must not write back the position that a track change reset to zero.
    if (audio.ended) return;
    if (
      Number.isFinite(audio.duration) &&
      audio.duration > 0 &&
      audio.currentTime >= audio.duration
    ) {
      return;
    }
    if (audio.currentTime > 0) this.errorCount = 0;
    if (this.resumeAtMs === null) {
      usePlayer.getState().setPosition(Math.round(audio.currentTime * 1000));
    }
    if (
      Number.isFinite(audio.duration) &&
      audio.duration > 0 &&
      audio.currentTime / audio.duration >= 0.8
    ) {
      this.maybePreload();
    }
  };

  private handleMetadata = (event: Event): void => {
    if (this.ignores(event)) return;
    // Until the new track's loadedmetadata, a durationchange still reports the previous
    // track's duration; only loadedmetadata belongs to the new track.
    if (this.trackChangePending && event.type !== "loadedmetadata") return;
    this.trackChangePending = false;
    const duration = this.current.duration;
    if (Number.isFinite(duration) && duration > 0) {
      usePlayer.getState().setDuration(Math.round(duration * 1000));
    }
    if (event.type === "loadedmetadata" && this.resumeAtMs !== null) {
      this.current.currentTime = this.resumeAtMs / 1000;
      this.resumeAtMs = null;
      return;
    }
    if (this.resumeAtMs === null) this.seekToRestoredPosition();
  };

  /** Seek once to the restored position after the metadata loaded (restored playback stays paused). */
  private seekToRestoredPosition(): void {
    const trackId = this.lastTrackId;
    if (trackId === null || trackId === this.restoredSeekFor) return;
    this.restoredSeekFor = trackId;
    const positionMs = usePlayer.getState().positionMs;
    if (positionMs > 0 && Math.abs(this.current.currentTime * 1000 - positionMs) > 1000) {
      this.current.currentTime = positionMs / 1000;
    }
  }

  private handleEnded = (event: Event): void => {
    if (this.ignores(event)) return;
    const lastTrackId = this.lastTrackId;
    usePlayer.getState().ended();
    if (usePlayer.getState().isPlaying && this.lastTrackId === lastTrackId) {
      this.current.currentTime = 0;
      this.startPlay();
    }
  };

  private handlePause = (event: Event): void => {
    if (this.ignores(event)) return;
    const audio = this.current;
    if (audio.paused && !audio.ended && usePlayer.getState().isPlaying) {
      usePlayer.getState().pause();
    }
  };

  private handlePlaying = (event: Event): void => {
    if (this.ignores(event)) return;
    if (!this.current.paused && !usePlayer.getState().isPlaying) {
      usePlayer.getState().play();
    }
    void playerSync.report();
  };

  private handleWaiting = (event: Event): void => {
    if (this.ignores(event)) return;
    void checkConnection();
  };

  private handleError = (event: Event): void => {
    if (event.currentTarget !== this.current) return;
    if (usePlayer.getState().role === "remote") {
      this.needsReload = true;
      return;
    }
    const state = usePlayer.getState();
    const trackId = this.lastTrackId;
    const index = state.index;
    const track = currentTrack(state);
    if (track && this.current.src.includes("/offline/audio/")) {
      useOffline.getState().markMissing(track.youtube_id);
      this.reload();
      return;
    }
    this.needsReload = true;
    if (!state.isPlaying) return;
    void checkConnection().then((online) => {
      if (usePlayer.getState().role === "remote") return;
      if (!this.started || this.lastTrackId !== trackId || usePlayer.getState().index !== index) return;
      if (online) {
        this.errorCount += 1;
        if (this.errorCount >= 3) {
          usePlayer.getState().pause();
          usePlayer.setState({
            notice: { code: "tracks_failed", name: null, key: `failed:${performance.now()}` },
          });
          this.errorCount = 0;
        } else {
          automatically(() => usePlayer.getState().next());
        }
      } else {
        const current = usePlayer.getState();
        const candidate = nextPlayable(current);
        const nextTrack = candidate === null ? null : current.queue[candidate];
        if (nextTrack && isPlayable(nextTrack)) {
          automatically(() => usePlayer.getState().next());
        } else {
          usePlayer.setState({ waitingForNetwork: true });
        }
      }
    });
  };
}

export function useAudioEngine(): void {
  useEffect(() => {
    const engine = createNativeEngine() ?? new AudioEngine();
    engine.start();
    return () => engine.stop();
  }, []);
}
