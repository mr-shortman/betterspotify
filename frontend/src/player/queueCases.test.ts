/** The queue rules shared with the server, which runs the same cases for the commands of native apps. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnection } from "../lib/connection";
import type { PlayerContext, RepeatMode, Track } from "../lib/types";
import { fakeTrack } from "../test/fakePlayerServer";
import { queuedPositions, withQueued } from "./queue";
import { resetPlayer, usePlayer } from "./store";

interface Case {
  name: string;
  state: {
    queue: number[];
    original_queue: number[] | null;
    queued?: number[];
    index: number;
    shuffle: boolean;
    smart_shuffle?: boolean;
    context?: PlayerContext;
    repeat: RepeatMode;
    is_playing: boolean;
    position_ms: number;
  };
  unready?: number[];
  random?: number[];
  command: { type: string; on?: boolean; smart?: boolean; track_ids?: number[]; index?: number; from?: number; to?: number; mode?: RepeatMode; position_ms?: number; part?: "queued" | "context"; context?: PlayerContext };
  expected: Record<string, unknown>;
}

const cases = JSON.parse(
  readFileSync(resolve(process.cwd(), "../shared/queue-cases.json"), "utf-8"),
) as Case[];

function run({ command }: Case, tracks: (ids: number[]) => Track[]): void {
  const player = usePlayer.getState();
  const added = tracks(command.track_ids ?? []);
  switch (command.type) {
    case "play_context":
      return player.playContext(added, command.index ?? 0, command.context ?? { type: "tracks", id: null });
    case "play_next":
      return player.playNext(added);
    case "add_to_queue":
      return player.addToQueue(added);
    case "start_radio":
      return player.startRadio(added[0] as Track);
    case "shuffle":
      return player.setShuffle(command.on ? (command.smart ? "smart" : "on") : "off");
    case "accept_suggestion":
      return player.acceptSuggestion((added[0] as Track).id, command.context as PlayerContext);
    case "repeat":
      while (usePlayer.getState().repeat !== command.mode) player.cycleRepeat();
      return;
    case "remove":
      return player.removeFromQueue(command.index ?? -1);
    case "move":
      return player.moveInQueue(command.from ?? -1, command.to ?? -1);
    case "jump":
      return player.playFromQueue(command.index ?? -1);
    case "clear":
      return player.clearUpcoming(command.part);
    case "seek":
      return player.seek(command.position_ms ?? 0);
    case "play":
    case "pause":
    case "next":
    case "previous":
    case "ended":
      return player[command.type]();
    default:
      throw new Error(`Unknown command ${command.type}`);
  }
}

beforeEach(() => {
  resetPlayer();
  useConnection.setState({ online: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("shared queue cases", () => {
  it.each(cases.map((item) => [item.name, item] as const))("%s", (_name, item) => {
    const tracks = (ids: number[]) =>
      ids.map((id) => fakeTrack(id, { status: item.unready?.includes(id) ? "pending" : "ready" }));
    const { state } = item;
    usePlayer.setState({
      queue: tracks(state.queue).map((track, position) => withQueued(track, state.queued?.includes(position) ?? false)),
      originalQueue: state.original_queue && tracks(state.original_queue),
      index: state.index,
      shuffle: state.shuffle,
      smartShuffle: state.smart_shuffle ?? false,
      ...(state.context ? { context: state.context } : {}),
      repeat: state.repeat,
      isPlaying: state.is_playing,
      positionMs: state.position_ms,
    });
    const random = [...(item.random ?? [])];
    vi.spyOn(Math, "random").mockImplementation(() => random.shift() ?? 0);
    run(item, tracks);
    const after = usePlayer.getState();
    const result: Record<string, unknown> = {
      queue: after.queue.map((track) => track.id),
      original_queue: after.originalQueue?.map((track) => track.id) ?? null,
      queued: queuedPositions(after.queue),
      index: after.index,
      shuffle: after.shuffle,
      smart_shuffle: after.smartShuffle,
      repeat: after.repeat,
      is_playing: after.isPlaying,
      position_ms: after.positionMs,
    };
    const names = Object.keys(item.expected);
    expect(Object.fromEntries(names.map((name) => [name, result[name]]))).toEqual(item.expected);
  });
});
