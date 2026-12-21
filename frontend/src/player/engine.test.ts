import { beforeEach, describe, expect, it } from "vitest";
import type { PlayerContext, Track } from "../lib/types";
import { AudioEngine } from "./engine";
import { useNormalization } from "./normalization";
import { resetPlayer, usePlayer } from "./store";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    ...overrides,
  };
}

const ctx: PlayerContext = { type: "tracks", id: null };

class FakeAudio {
  private source = "";
  srcHistory: string[] = [];
  currentTime = 0;
  duration = Number.NaN;
  volume = 1;
  preload = "";
  paused = true;
  ended = false;
  playCalls = 0;
  pauseCalls = 0;
  playResult: () => Promise<void> = () => Promise.resolve();
  listeners = new Map<string, Set<EventListener>>();

  get src(): string {
    return this.source;
  }

  set src(value: string) {
    this.source = value;
    this.srcHistory.push(value);
  }

  play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    return this.playResult();
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }

  addEventListener(type: string, listener: EventListener): void {
    const list = this.listeners.get(type) ?? new Set<EventListener>();
    list.add(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    const event = new Event(type);
    Object.defineProperty(event, "currentTarget", { value: this, configurable: true });
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener.call(this, event);
    }
  }
}

function setupEngine(options?: { singleElement: boolean }) {
  const audios: FakeAudio[] = [];
  const engine = new AudioEngine(
    () => {
      const audio = new FakeAudio();
      audios.push(audio);
      return audio as unknown as HTMLAudioElement;
    },
    options,
  );
  engine.start();
  return { audios, engine };
}

beforeEach(() => {
  resetPlayer();
  useNormalization.getState().setEnabled(false);
});

describe("AudioEngine", () => {
  it("sets the stream URL and volume when the current track changes", () => {
    const { audios, engine } = setupEngine();
    usePlayer.getState().setVolume(0.5);
    usePlayer.getState().playContext([track(1)], 0, ctx);
    expect(audios[0]!.src.endsWith("/api/tracks/1/stream")).toBe(true);
    expect(audios[0]!.volume).toBe(0.5);
    expect(audios[0]!.playCalls).toBe(1);
    engine.stop();
  });

  it("preloads the next track once at 80 % and swaps elements on next", () => {
    const { audios, engine } = setupEngine();
    const [current, preload] = audios;
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    expect(current!.src.endsWith("/api/tracks/1/stream")).toBe(true);
    expect(current!.srcHistory).toHaveLength(1);

    current!.duration = 100;
    current!.currentTime = 80;
    current!.dispatch("timeupdate");
    expect(usePlayer.getState().positionMs).toBe(80000);
    expect(preload!.src.endsWith("/api/tracks/2/stream")).toBe(true);
    expect(preload!.srcHistory).toHaveLength(1);

    current!.currentTime = 85;
    current!.dispatch("timeupdate");
    expect(preload!.srcHistory).toHaveLength(1);

    usePlayer.getState().next();
    expect(usePlayer.getState().index).toBe(1);
    expect(audios[1]!.srcHistory).toHaveLength(1);
    expect(audios[0]!.srcHistory).toHaveLength(1);
    expect(audios[1]!.playCalls).toBe(1);
    expect(audios[0]!.pauseCalls).toBeGreaterThan(0);
    engine.stop();
  });

  it("moves to the next track on ended and error events", () => {
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    current.dispatch("ended");
    expect(usePlayer.getState().index).toBe(1);
    expect(current.src.endsWith("/api/tracks/2/stream")).toBe(true);
    current.dispatch("error");
    expect(usePlayer.getState().index).toBe(2);
    expect(current.src.endsWith("/api/tracks/3/stream")).toBe(true);
    engine.stop();
  });

  it("restarts the current track on ended with repeat one", () => {
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.setState({ repeat: "one", positionMs: 180000 });
    current.currentTime = 180;
    current.dispatch("ended");
    expect(usePlayer.getState().index).toBe(0);
    expect(usePlayer.getState().positionMs).toBe(0);
    expect(usePlayer.getState().isPlaying).toBe(true);
    expect(current.currentTime).toBe(0);
    expect(current.playCalls).toBe(2);
    engine.stop();
  });

  it("sets position, duration and applies seeks", () => {
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.getState().playContext([track(1)], 0, ctx);
    current.duration = 123.4;
    current.dispatch("loadedmetadata");
    expect(usePlayer.getState().durationMs).toBe(123400);
    current.dispatch("durationchange");
    current.currentTime = 12.5;
    current.dispatch("timeupdate");
    expect(usePlayer.getState().positionMs).toBe(12500);

    usePlayer.getState().seek(5000);
    expect(current.currentTime).toBe(5);
    expect(usePlayer.getState().seekRequest).toBeNull();
    engine.stop();
  });

  it("seeks to the restored position after loadedmetadata and stays paused", () => {
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.setState({ queue: [track(5)], index: 0, positionMs: 30000, isPlaying: false, context: ctx });
    expect(current.src.endsWith("/api/tracks/5/stream")).toBe(true);
    expect(current.playCalls).toBe(0);
    current.dispatch("loadedmetadata");
    expect(current.currentTime).toBe(30);
    current.dispatch("loadedmetadata"); // only once per track
    expect(current.currentTime).toBe(30);
    engine.stop();
  });

  it("turns louder tracks down when normalization is enabled", () => {
    const { audios, engine } = setupEngine();
    useNormalization.getState().setEnabled(true);
    usePlayer.getState().playContext([track(1, { gain_db: -6 })], 0, ctx);
    expect(audios[0]!.volume).toBeCloseTo(0.501, 3);
    useNormalization.getState().setEnabled(false);
    expect(audios[0]!.volume).toBe(1);
    engine.stop();
  });

  it("uses one element without preloading on iOS", () => {
    const { audios, engine } = setupEngine({ singleElement: true });
    expect(audios).toHaveLength(1);
    const current = audios[0]!;
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    expect(audios).toHaveLength(1);
    expect(current.src.endsWith("/api/tracks/1/stream")).toBe(true);

    current.duration = 100;
    current.currentTime = 80;
    current.dispatch("timeupdate");
    expect(audios).toHaveLength(1);
    expect(current.srcHistory).toHaveLength(1);

    current.currentTime = 100;
    current.ended = true;
    current.dispatch("ended");
    expect(current.src.endsWith("/api/tracks/2/stream")).toBe(true);
    expect(current.playCalls).toBe(2);
    expect(current.paused).toBe(false);
    engine.stop();
  });

  it("sets isPlaying to false when play() is rejected", async () => {
    const { audios, engine } = setupEngine();
    audios[0]!.playResult = () => Promise.reject(new Error("blocked"));
    usePlayer.getState().playContext([track(1)], 0, ctx);
    await Promise.resolve();
    await Promise.resolve();
    expect(usePlayer.getState().isPlaying).toBe(false);
    engine.stop();
  });

  it("keeps isPlaying when play() rejects with AbortError or NotSupportedError", async () => {
    for (const name of ["AbortError", "NotSupportedError"]) {
      resetPlayer();
      const { audios, engine } = setupEngine();
      audios[0]!.playResult = () => Promise.reject(new DOMException("rejected", name));
      usePlayer.getState().playContext([track(1)], 0, ctx);
      await Promise.resolve();
      await Promise.resolve();
      expect(usePlayer.getState().isPlaying).toBe(true);
      engine.stop();
    }
  });

  it("sets isPlaying to false when play() rejects with NotAllowedError", async () => {
    const { audios, engine } = setupEngine();
    audios[0]!.playResult = () => Promise.reject(new DOMException("blocked", "NotAllowedError"));
    usePlayer.getState().playContext([track(1)], 0, ctx);
    await Promise.resolve();
    await Promise.resolve();
    expect(usePlayer.getState().isPlaying).toBe(false);
    engine.stop();
  });

  it("pauses the store when the current element is paused from outside", () => {
    const { audios, engine } = setupEngine();
    const [current, preload] = audios;
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    expect(usePlayer.getState().isPlaying).toBe(true);

    preload!.paused = true;
    preload!.dispatch("pause");
    expect(usePlayer.getState().isPlaying).toBe(true);

    current!.paused = true;
    current!.ended = true;
    current!.dispatch("pause");
    expect(usePlayer.getState().isPlaying).toBe(true);

    current!.paused = true;
    current!.ended = false;
    current!.dispatch("pause");
    expect(usePlayer.getState().isPlaying).toBe(false);
    engine.stop();
  });

  it("resumes the store when the current element starts playing", () => {
    const { audios, engine } = setupEngine();
    const [current, preload] = audios;
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    usePlayer.getState().pause();
    expect(usePlayer.getState().isPlaying).toBe(false);

    preload!.paused = false;
    preload!.dispatch("playing");
    expect(usePlayer.getState().isPlaying).toBe(false);

    current!.paused = false;
    current!.dispatch("playing");
    expect(usePlayer.getState().isPlaying).toBe(true);
    engine.stop();
  });

  it("restarts playback when ended lands on the same track twice in the queue", () => {
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.getState().playContext([track(1), track(1)], 0, ctx);
    current.currentTime = 180;
    current.ended = true;
    current.dispatch("ended");
    expect(usePlayer.getState().index).toBe(1);
    expect(usePlayer.getState().positionMs).toBe(0);
    expect(current.currentTime).toBe(0);
    expect(current.playCalls).toBe(2);
    expect(current.paused).toBe(false);
    engine.stop();
  });

  it("restarts playback with repeat all and a single track", () => {
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.setState({ repeat: "all" });
    current.currentTime = 180;
    current.ended = true;
    current.dispatch("ended");
    expect(usePlayer.getState().index).toBe(0);
    expect(usePlayer.getState().positionMs).toBe(0);
    expect(current.currentTime).toBe(0);
    expect(current.playCalls).toBe(2);
    expect(current.paused).toBe(false);
    engine.stop();
  });
});
