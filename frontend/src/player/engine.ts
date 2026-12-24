import { useEffect } from "react";
import { checkConnection, useConnection } from "../lib/connection";
import { isIos } from "../lib/platform";
import type { Track } from "../lib/types";
import { isPlayable, nextPlayable, sourceUrl } from "../offline/playable";
import { useOffline } from "../offline/store";
import { crossfadeMs, fadeGains, useCrossfade } from "./crossfade";
import { JOIN_AHEAD_MS, StartDelay } from "./gapless";
import { effectiveVolume, useNormalization } from "./normalization";
import type { PlayerStoreState } from "./store";
import { playerSync } from "./session";
import { automatically, currentTrack, usePlayer } from "./store";

type AudioFactory = () => HTMLAudioElement;
type Unsubscribe = () => void;

/** The next track is loaded at least this long before it begins. */
const PRELOAD_AHEAD_MS = 15_000;
/** With less than this left, for example after a seek, the track simply ends. */
const MIN_FADE_MS = 300;
const FADE_STEP_MS = 50;
/** Without a crossfade the outgoing track gets this much more time, so that nothing of its end is missing. */
const TAIL_MS = 500;
/** The timer may come this much too early without another round. */
const JOIN_SLACK_MS = 8;

/** Gets its sound from the server and not from this device. */
function isStream(element: HTMLAudioElement): boolean {
  return element.src.includes("/api/tracks/");
}

/** Also stops what the browser loads ahead. */
function unload(element: HTMLAudioElement): void {
  element.pause();
  element.removeAttribute("src");
  element.load();
}

/** In the offline mode a track without a file must not even be asked for. */
function isForbidden(track: Track): boolean {
  return useConnection.getState().offlineMode && !isPlayable(track);
}

/** Two tracks sound at once; the spare element plays the outgoing one until it is over. */
interface Fade {
  ms: number;
  /** No crossfade: both have their full volume, and the end of one meets the beginning of the other. */
  gapless: boolean;
  startedAt: number;
  outgoingGainDb: number | null;
  timer: ReturnType<typeof setInterval>;
}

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
  /** Set while `ended()` changes the track before the end of the current one. */
  private upcomingFade: Pick<Fade, "ms" | "gapless" | "outgoingGainDb"> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly startDelay = new StartDelay();
  private fade: Fade | null = null;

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

  /** Songs whose FLAC stream could not be played: they come as AAC until the connection is back. */
  private readonly failedFlac = new Set<string>();

  private url(track: Track): string {
    const native = track.source_audio?.flac && !this.failedFlac.has(track.youtube_id) &&
      Boolean(this.current.canPlayType("audio/flac"));
    return sourceUrl(track, native);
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
      if (!this.started) return;
      if (!previous.online && state.online) this.handleOnline();
      if (!previous.offlineMode && state.offlineMode) this.stopStreaming();
    });
    this.sync(usePlayer.getState());
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.endFade();
    this.cancelJoin();
    this.startDelay.cancel();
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
    let forbidden = false;
    try {
      if (state.role !== "local") {
        this.beSilent(state);
        return;
      }
      this.silenced = false;
      const track = currentTrack(state);
      forbidden = track !== null && isForbidden(track);
      const url = track && !forbidden ? this.url(track) : null;
      const trackId = track ? track.id : null;
      const trackChanged = trackId !== this.lastTrackId;
      if (trackChanged || !state.isPlaying) this.endFade();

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
          this.needsReload = forbidden;
        } else if (this.preload?.src.endsWith(url) && !this.preload.error) {
          const oldCurrent = this.current;
          this.current = this.preload;
          this.preload = oldCurrent;
          if (this.upcomingFade !== null) this.beginFade(this.upcomingFade);
          else oldCurrent.pause();
          if (this.current.currentTime > 0) this.current.currentTime = 0;
          // Its metadata arrived while it was the spare element. A corrected length later is no reason to seek.
          this.takeDuration();
          this.restoredSeekFor = trackId;
          if (state.isPlaying) this.startDelay.measure(this.current);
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
    if (forbidden && state.isPlaying) this.skipForbidden();
  }

  /** The offline mode is on: what comes from the server ends now, also what is already loaded of it. */
  private stopStreaming(): void {
    if (this.preload && isStream(this.preload)) {
      this.endFade();
      unload(this.preload);
      this.preloadRequestedFor = null;
    }
    if (!isStream(this.current)) return;
    this.endFade();
    unload(this.current);
    this.needsReload = true;
    const state = usePlayer.getState();
    // Downloaded since it began: goes on from the file.
    if (state.role === "local" && state.isPlaying) this.reload();
  }

  /** The current track is not on this device: go on with one that is. */
  private skipForbidden(): void {
    const state = usePlayer.getState();
    const next = nextPlayable(state);
    const track = next === null ? undefined : state.queue[next];
    if (track && isPlayable(track)) {
      automatically(() => usePlayer.getState().next());
      return;
    }
    state.pause();
    usePlayer.setState({ notice: { code: "not_downloaded", name: null, key: `offline:${performance.now()}` } });
  }

  /** Another device makes the sound: keep the element, but paused. */
  private beSilent(state: PlayerStoreState): void {
    if (!this.silenced) {
      this.silenced = true;
      this.endFade();
      this.current.pause();
      this.trackChangePending = false;
      this.lastPlaying = false;
    }
    if (state.seekRequest !== null) usePlayer.getState().consumeSeek();
  }

  /** Events of the spare element, and of any element while another device plays, mean nothing. */
  private ignores(event: Event): boolean {
    return event.currentTarget !== this.current || usePlayer.getState().role !== "local";
  }

  /** Set `audio.volume` to the normalized volume; reacts to volume, track and setting changes. */
  private applyVolume(enabled: boolean): void {
    const state = usePlayer.getState();
    const track = currentTrack(state);
    const volume = effectiveVolume(state.volume, track ? track.gain_db : null, enabled);
    if (this.fade === null || this.preload === null) {
      this.current.volume = volume;
      return;
    }
    const gains = this.fade.gapless
      ? { incoming: 1, outgoing: 1 }
      : fadeGains((performance.now() - this.fade.startedAt) / this.fade.ms);
    this.current.volume = volume * gains.incoming;
    this.preload.volume = effectiveVolume(state.volume, this.fade.outgoingGainDb, enabled) * gains.outgoing;
  }

  /** The track that can begin before the current one is over; null when the spare element cannot play one. */
  private follower(): Track | null {
    const state = usePlayer.getState();
    if (this.preload === null || this.fade !== null || this.resumeAtMs !== null) return null;
    if (state.role !== "local" || !state.isPlaying || state.repeat === "one") return null;
    const next = nextPlayable(state);
    const nextTrack = next === null ? undefined : state.queue[next];
    return !nextTrack || nextTrack.id === this.lastTrackId ? null : nextTrack;
  }

  /** How long the current track and the next one overlap; 0 when the track just plays to its end. */
  private crossfadeLength(durationMs: number): number {
    const nextTrack = this.follower();
    if (nextTrack === null) return 0;
    return crossfadeMs(useCrossfade.getState().seconds, durationMs, (nextTrack.duration_s ?? 0) * 1000);
  }

  /** The current track ends soon: the next one starts so that it is heard right then. */
  private joinAt(leftMs: number): void {
    if (leftMs > JOIN_AHEAD_MS || this.joinTimer !== null || this.follower() === null) return;
    this.joinTimer = setTimeout(() => {
      this.joinTimer = null;
      const audio = this.current;
      // Looked at again: the user may have paused or moved the track, or skipped it.
      const nowLeftMs = (audio.duration - audio.currentTime) * 1000;
      if (!(nowLeftMs > 0) || audio.paused || audio.ended) return;
      if (nowLeftMs - this.startDelay.ms > JOIN_SLACK_MS) this.joinAt(nowLeftMs);
      else this.overlap(nowLeftMs + TAIL_MS, true);
    }, Math.max(0, leftMs - this.startDelay.ms));
  }

  private cancelJoin(): void {
    if (this.joinTimer !== null) clearTimeout(this.joinTimer);
    this.joinTimer = null;
  }

  /** The next track becomes the current one now, while this one plays its last `ms` in the spare element. */
  private overlap(ms: number, gapless: boolean): void {
    const state = usePlayer.getState();
    const nextTrack = this.follower();
    if (!nextTrack || !this.preload) return;
    // Not loaded yet: tried again with what is left, and at the end the track simply changes.
    if (!this.preload.src.endsWith(this.url(nextTrack)) || this.preload.error || this.preload.readyState < 3) return;
    this.cancelJoin();
    this.upcomingFade = { ms, gapless, outgoingGainDb: currentTrack(state)?.gain_db ?? null };
    try {
      state.ended();
    } finally {
      this.upcomingFade = null;
    }
  }

  private beginFade(fade: Pick<Fade, "ms" | "gapless" | "outgoingGainDb">): void {
    const timer = setInterval(() => {
      if (this.fade !== null && performance.now() - this.fade.startedAt >= this.fade.ms) this.endFade();
      this.applyVolume(useNormalization.getState().enabled);
    }, FADE_STEP_MS);
    this.fade = { ...fade, startedAt: performance.now(), timer };
  }

  /** The outgoing track falls silent; the caller sets the volume of the other one. */
  private endFade(): void {
    if (this.fade === null) return;
    clearInterval(this.fade.timer);
    this.fade = null;
    this.preload?.pause();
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
        if (usePlayer.getState().role !== "local") return;
        if (name === "NotAllowedError") void playerSync.playBlocked();
        else usePlayer.getState().pause();
      });
    }
  }

  private reload(): void {
    const state = usePlayer.getState();
    const track = currentTrack(state);
    if (!track) return;
    if (isForbidden(track)) {
      this.needsReload = true;
      if (state.isPlaying) this.skipForbidden();
      return;
    }
    this.resumeAtMs = state.positionMs;
    this.needsReload = false;
    if (state.waitingForNetwork) usePlayer.setState({ waitingForNetwork: false });
    this.current.src = this.url(track);
    this.current.currentTime = 0;
    if (state.isPlaying) this.startPlay();
  }

  private handleOnline(): void {
    this.failedFlac.clear();
    const state = usePlayer.getState();
    if (!state.isPlaying || state.role !== "local") return;
    if (this.needsReload || this.current.readyState < 3) this.reload();
  }

  private maybePreload(): void {
    // During a crossfade the spare element still plays.
    if (!this.preload || this.fade !== null) return;
    const state = usePlayer.getState();
    const next = nextPlayable(state);
    if (next === null) return;
    const nextTrack = state.queue[next];
    if (!nextTrack) return;
    const url = this.url(nextTrack);
    if (this.preloadRequestedFor === url) return;
    this.preloadRequestedFor = url;
    if (!this.preload.src.endsWith(url)) this.preload.src = url;
    else if (this.preload.currentTime > 0) this.preload.currentTime = 0;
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
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      const leftMs = (audio.duration - audio.currentTime) * 1000;
      const fadeMs = this.crossfadeLength(audio.duration * 1000);
      if (audio.currentTime / audio.duration >= 0.8 || leftMs <= fadeMs + PRELOAD_AHEAD_MS) this.maybePreload();
      if (fadeMs > 0 && leftMs <= fadeMs && leftMs >= MIN_FADE_MS) this.overlap(leftMs, false);
      else if (fadeMs === 0 || leftMs < MIN_FADE_MS) this.joinAt(leftMs);
    }
  };

  private handleMetadata = (event: Event): void => {
    if (this.ignores(event)) return;
    // Until the new track's loadedmetadata, a durationchange still reports the previous
    // track's duration; only loadedmetadata belongs to the new track.
    if (this.trackChangePending && event.type !== "loadedmetadata") return;
    this.trackChangePending = false;
    this.takeDuration();
    if (event.type === "loadedmetadata" && this.resumeAtMs !== null) {
      this.current.currentTime = this.resumeAtMs / 1000;
      this.resumeAtMs = null;
      return;
    }
    if (this.resumeAtMs === null) this.seekToRestoredPosition();
  };

  private takeDuration(): void {
    const duration = this.current.duration;
    if (Number.isFinite(duration) && duration > 0) {
      usePlayer.getState().setDuration(Math.round(duration * 1000));
    }
  }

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

  /** The next track could not be loaded ahead. As FLAC it is loaded again in AAC, anything else gets another
   * chance when it is its turn: an element with an error would stay silent without telling anybody. */
  private handlePreloadError(): void {
    const next = nextPlayable(usePlayer.getState());
    const track = next === null ? undefined : usePlayer.getState().queue[next];
    if (!track || !this.preload?.src.includes("/stream.flac?") || !this.preload.src.endsWith(this.url(track))) return;
    this.failedFlac.add(track.youtube_id);
    this.preloadRequestedFor = null;
  }

  private handleError = (event: Event): void => {
    if (event.currentTarget !== this.current) {
      this.handlePreloadError();
      return;
    }
    if (usePlayer.getState().role !== "local") {
      this.needsReload = true;
      return;
    }
    const state = usePlayer.getState();
    const trackId = this.lastTrackId;
    const index = state.index;
    const track = currentTrack(state);
    if (track && this.current.src.includes("/stream.flac?") && !this.failedFlac.has(track.youtube_id)) {
      this.failedFlac.add(track.youtube_id);
      this.reload();
      return;
    }
    if (track && this.current.src.includes("/offline/audio/")) {
      useOffline.getState().markMissing(track.youtube_id);
      this.reload();
      return;
    }
    this.needsReload = true;
    if (!state.isPlaying) return;
    void checkConnection().then((online) => {
      if (usePlayer.getState().role !== "local") return;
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
    const engine = new AudioEngine();
    engine.start();
    return () => engine.stop();
  }, []);
}
