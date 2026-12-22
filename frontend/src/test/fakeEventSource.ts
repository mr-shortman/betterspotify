import type { PlayerSession, SyncEvent, Versions } from "../lib/types";

/** Stands in for `EventSource`; `emit` delivers an event like the server does. */
export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static get last(): FakeEventSource {
    const source = FakeEventSource.instances.at(-1);
    if (source === undefined) throw new Error("No stream was opened");
    return source;
  }

  readyState = 1;
  private listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close() {
    this.readyState = 2;
  }

  get closed(): boolean {
    return this.readyState === 2;
  }

  emit(type: string, data: unknown = {}, id = "") {
    const event = new MessageEvent(type, { data: JSON.stringify(data), lastEventId: id });
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  fail(readyState: 0 | 2) {
    this.readyState = readyState;
    for (const listener of this.listeners.get("error") ?? []) listener(new Event("error"));
  }

  sync(player: PlayerSession, versions: Versions = {}, streamId = "s1") {
    const data: SyncEvent = {
      epoch: player.epoch,
      stream_id: streamId,
      player: { ...player },
      devices: [],
      party: { epoch: player.epoch, seq: 0, party: null, invitations: [] },
      versions,
    };
    this.emit("sync", data);
  }
}
