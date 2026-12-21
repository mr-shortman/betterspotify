import { useEffect } from "react";
import { isIos } from "../lib/platform";
import { effectiveVolume, useNormalization } from "./normalization";
import type { PlayerStoreState } from "./store";
import { currentTrack, usePlayer } from "./store";
import { nextIndex, streamUrl } from "./queue";

type AudioFactory = () => HTMLAudioElement;
type Unsubscribe = () => void;

export class AudioEngine {
  private current: HTMLAudioElement;
  private preload: HTMLAudioElement | null;
  private readonly singleElement: boolean;
  private unsubscribe: Unsubscribe | null = null;
  private unsubscribeNormalization: Unsubscribe | null = null;
  private started = false;
  private lastUrl: string | null = null;
  private lastPlaying = false;
  private preloadRequestedFor: string | null = null;
  private restoredSeekFor: string | null = null;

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
      element.addEventListener("pause", this.handlePause);
      element.addEventListener("playing", this.handlePlaying);
    }
    this.unsubscribe = usePlayer.subscribe((state) => this.sync(state));
    this.unsubscribeNormalization = useNormalization.subscribe((settings) =>
      this.applyVolume(settings.enabled),
    );
    this.sync(usePlayer.getState());
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeNormalization?.();
    this.unsubscribeNormalization = null;
    for (const element of this.elements()) {
      element.removeEventListener("timeupdate", this.handleTimeUpdate);
      element.removeEventListener("loadedmetadata", this.handleMetadata);
      element.removeEventListener("durationchange", this.handleMetadata);
      element.removeEventListener("ended", this.handleEnded);
      element.removeEventListener("error", this.handleError);
      element.removeEventListener("pause", this.handlePause);
      element.removeEventListener("playing", this.handlePlaying);
      element.pause();
    }
  }

  private sync(state: PlayerStoreState): void {
    if (!this.started) return;
    const track = currentTrack(state);
    const url = track ? streamUrl(track.id) : null;
    const trackChanged = url !== this.lastUrl;

    if (trackChanged) {
      this.lastUrl = url;
      this.preloadRequestedFor = null;
      this.restoredSeekFor = null;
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
      this.current.currentTime = state.seekRequest / 1000;
      usePlayer.getState().consumeSeek();
    }
  }

  /** Set `audio.volume` to the normalized volume; reacts to volume, track and setting changes. */
  private applyVolume(enabled: boolean): void {
    const state = usePlayer.getState();
    const track = currentTrack(state);
    this.current.volume = effectiveVolume(state.volume, track ? track.gain_db : null, enabled);
  }

  private startPlay(): void {
    const result = this.current.play();
    if (result && typeof result.catch === "function") {
      void result.catch((error: unknown) => {
        const name =
          error && typeof error === "object" && "name" in error
            ? (error as { name?: unknown }).name
            : null;
        if (name === "AbortError" || name === "NotSupportedError") return;
        usePlayer.setState({ isPlaying: false });
      });
    }
  }

  private maybePreload(): void {
    if (!this.preload) return;
    const state = usePlayer.getState();
    const next = nextIndex(state.queue.length, state.index, state.repeat);
    if (next === null) return;
    const nextTrack = state.queue[next];
    if (!nextTrack) return;
    const url = streamUrl(nextTrack.id);
    if (this.preloadRequestedFor === url) return;
    this.preloadRequestedFor = url;
    if (!this.preload.src.endsWith(url)) this.preload.src = url;
  }

  private handleTimeUpdate = (event: Event): void => {
    if (event.currentTarget !== this.current) return;
    const audio = this.current;
    usePlayer.getState().setPosition(Math.round(audio.currentTime * 1000));
    if (
      Number.isFinite(audio.duration) &&
      audio.duration > 0 &&
      audio.currentTime / audio.duration >= 0.8
    ) {
      this.maybePreload();
    }
  };

  private handleMetadata = (event: Event): void => {
    if (event.currentTarget !== this.current) return;
    const duration = this.current.duration;
    if (Number.isFinite(duration) && duration > 0) {
      usePlayer.getState().setDuration(Math.round(duration * 1000));
    }
    this.seekToRestoredPosition();
  };

  /** Seek once to the restored position after the metadata loaded (restored playback stays paused). */
  private seekToRestoredPosition(): void {
    const url = this.lastUrl;
    if (url === null || url === this.restoredSeekFor) return;
    this.restoredSeekFor = url;
    const positionMs = usePlayer.getState().positionMs;
    if (positionMs > 0 && Math.abs(this.current.currentTime * 1000 - positionMs) > 1000) {
      this.current.currentTime = positionMs / 1000;
    }
  }

  private handleEnded = (event: Event): void => {
    if (event.currentTarget !== this.current) return;
    const lastUrl = this.lastUrl;
    usePlayer.getState().ended();
    if (usePlayer.getState().isPlaying && this.lastUrl === lastUrl) {
      this.current.currentTime = 0;
      this.startPlay();
    }
  };

  private handlePause = (event: Event): void => {
    if (event.currentTarget !== this.current) return;
    const audio = this.current;
    if (audio.paused && !audio.ended && usePlayer.getState().isPlaying) {
      usePlayer.getState().pause();
    }
  };

  private handlePlaying = (event: Event): void => {
    if (event.currentTarget !== this.current) return;
    if (!this.current.paused && !usePlayer.getState().isPlaying) {
      usePlayer.getState().play();
    }
  };

  private handleError = (event: Event): void => {
    if (event.currentTarget !== this.current) return;
    usePlayer.getState().next();
  };
}

export function useAudioEngine(): void {
  useEffect(() => {
    const engine = new AudioEngine();
    engine.start();
    return () => engine.stop();
  }, []);
}
