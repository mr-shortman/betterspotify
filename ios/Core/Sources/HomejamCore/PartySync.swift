/// A party: several users share one queue, and any of their devices can play it at the same time. Port of
/// `frontend/src/party/sync.ts`; the rules are in `docs/architecture.md`, section 5. While the user is in a party the
/// player shows it with the role `party`, its actions become commands, and the own session waits.
import Foundation
import Observation

public struct PartyAddedBy: Codable, Hashable, Sendable {
    /// `user` or `guest`.
    public var kind: String
    public var id: Int
    /// Missing for an anonymous guest.
    public var name: String?
}

public struct PartySpeaker: Codable, Hashable, Identifiable, Sendable {
    public var kind: String
    public var id: String
    /// Who switched it on.
    public var userId: Int
    public var name: String
    public var type: String
    public var volume: Double?
}

public struct PartyGuest: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var name: String?
}

public struct Party: Codable, Hashable, Sendable {
    public var id: String
    public var host: UserRef
    /// Last part of the address for guests; missing when the party is internal.
    public var link: String?
    public var members: [UserRef]
    public var invited: [UserRef]
    public var guests: [PartyGuest]
    public var queueRevision: Int
    public var entryId: Int?
    public var trackId: Int?
    public var nextEntryId: Int?
    public var isPlaying: Bool
    public var positionMs: Int
    /// When position 0 of the track is heard, on the clock of `GET /api/time`; missing while paused.
    public var startAtMs: Double?
    /// The same clock when this was sent.
    public var nowMs: Double
    public var durationMs: Int?
    /// The next entry begins this long before the end of the current one; above 0 the two fade.
    public var overlapMs: Double?
    /// Servers before shuffle, repeat and crossfade in a party do not send them.
    public var shuffle: Bool?
    public var `repeat`: RepeatMode?
    public var crossfadeS: Int?
    public var speakers: [PartySpeaker]
}

public struct PartyInvitation: Codable, Hashable, Identifiable, Sendable {
    public var partyId: String
    public var host: UserRef

    public var id: String { partyId }
}

public struct PartyView: Codable, Hashable, Sendable {
    public var epoch: String
    public var seq: Int
    public var party: Party?
    public var invitations: [PartyInvitation]
    /// Only in the answer to a command.
    public var added: Int?
}

public struct PartyEntry: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var track: Track
    /// Missing: it came with the queue of the host.
    public var addedBy: PartyAddedBy?
}

public struct PartyQueue: Codable, Sendable {
    public var queueRevision: Int
    public var entries: [PartyEntry]
}

/// While playing, position 0 of the track is heard at the server time `startAtMs`.
public struct PartyTimeline: Equatable, Sendable {
    public struct Item: Equatable, Sendable {
        public var entryId: Int
        public var track: Track
    }

    public var item: Item
    public var durationMs: Double?
    public var playing: Bool
    public var startAtMs: Double
    /// The next track begins this long before the end.
    public var overlapMs = 0.0
    public var next: Item?

    /// The next track begins without waiting for the server, which announces the same a moment later.
    public var following: PartyTimeline? {
        guard playing, let next, let durationMs else { return nil }
        return PartyTimeline(
            item: next, durationMs: nil, playing: true, startAtMs: startAtMs + durationMs - overlapMs, next: nil)
    }

    /// Whether a speaker that already plays `other` is only ahead of the server.
    public func leads(to other: PartyTimeline?) -> Bool {
        following?.sounds(like: other) ?? false
    }

    /// Volume factors when the next track has played for `ms`. Equal power, like `fadeGains` in `player/crossfade.ts`;
    /// without a crossfade the end of one track meets the beginning of the other.
    public func gains(afterMs ms: Double) -> (outgoing: Double, incoming: Double) {
        guard overlapMs > 0 else { return (1, 1) }
        let angle = min(1, max(0, ms / overlapMs)) * Double.pi / 2
        return (cos(angle), sin(angle))
    }

    /// Whether a speaker that plays `other` is already right.
    public func sounds(like other: PartyTimeline?) -> Bool {
        guard let other else { return false }
        return item.entryId == other.item.entryId && item.track.youtubeId == other.item.track.youtubeId
            && playing == other.playing && abs(startAtMs - other.startAtMs) < 1
    }
}

/// The clock of the server, estimated like NTP: of several requests the fastest one is the most exact.
@MainActor
public final class ServerClock {
    public struct Answer: Codable, Sendable {
        public var epoch: String
        public var nowMs: Double
    }

    private struct Sample {
        var at: Double, roundTrip: Double, offset: Double
    }

    private let fetch: @MainActor () async throws -> Answer
    private var samples: [Sample] = []
    private var epoch: String?
    private var offset: Double?
    private var task: Task<Void, Never>?

    public init(fetch: @escaping @MainActor () async throws -> Answer) {
        self.fetch = fetch
    }

    /// The clock of this device in ms. The host time of the audio system counts the same way.
    public nonisolated static var local: Double { ProcessInfo.processInfo.systemUptime * 1000 }

    public func start() {
        guard task == nil else { return }
        task = Task { [weak self] in
            for count in 0... {
                await self?.sample()
                try? await Task.sleep(for: count < 7 ? .milliseconds(40) : .seconds(10))
                if self == nil || Task.isCancelled { return }
            }
        }
    }

    public func stop() {
        task?.cancel()
        task = nil
    }

    /// After a restart of the server its clock counts from another beginning.
    public func expect(epoch: String) {
        guard let known = self.epoch, known != epoch else { return }
        forget()
        guard task != nil else { return }
        stop()
        start()
    }

    /// The local time at which the clock of the server shows `serverMs`; nil while it is not known.
    public func localTime(of serverMs: Double) -> Double? {
        offset.map { serverMs - $0 }
    }

    private func forget() {
        (samples, offset, epoch) = ([], nil, nil)
    }

    private func sample() async {
        let sent = Self.local
        guard let answer = try? await fetch(), !Task.isCancelled else { return }
        let received = Self.local
        if epoch != nil && epoch != answer.epoch { forget() }
        epoch = answer.epoch
        samples.append(
            Sample(at: received, roundTrip: received - sent, offset: answer.nowMs - (sent + received) / 2))
        // The clocks of two devices drift apart, so old samples expire.
        samples.removeAll { received - $0.at > 90_000 }
        let best = samples.sorted { $0.roundTrip < $1.roundTrip }.prefix(3)
        offset = best.reduce(0) { $0 + $1.offset } / Double(best.count)
    }
}

@MainActor @Observable
public final class PartySync {
    public enum Message: Equatable, Sendable {
        case added(title: String), addedMany(Int), notAdded, ended
        case failed(APIError)
    }

    public private(set) var view: PartyView?
    /// The queue with the names of those who added something; the same order as in the player.
    public private(set) var entries: [PartyEntry] = []
    /// Whether this app is one of the speakers.
    public private(set) var speaking = false

    @ObservationIgnored public let clock: ServerClock
    @ObservationIgnored public var onMessage: @MainActor (Message) -> Void = { _ in }
    /// What this app has to play; nil when it is no speaker.
    @ObservationIgnored public var onTimeline: @MainActor (PartyTimeline?) -> Void = { _ in }
    @ObservationIgnored private let model: PlayerModel
    @ObservationIgnored private let session: PlayerSync
    @ObservationIgnored private let transport: PlayerTransport
    @ObservationIgnored private let clientId: String
    @ObservationIgnored private var epoch: String?
    @ObservationIgnored private var seq = -1
    @ObservationIgnored private var pastEpochs: Set<String> = []
    @ObservationIgnored private var queueRevision: Int?
    @ObservationIgnored private var loadingQueue = false
    /// The user leaves on purpose and needs no message.
    @ObservationIgnored private var leaving = false
    @ObservationIgnored private var anchor = (positionMs: 0.0, at: 0.0)
    @ObservationIgnored private var ticker: Task<Void, Never>?
    @ObservationIgnored private var volumeTask: Task<Void, Never>?

    public init(model: PlayerModel, session: PlayerSync, transport: PlayerTransport, clientId: String) {
        self.model = model
        self.session = session
        self.transport = transport
        self.clientId = clientId
        clock = ServerClock { try await transport.get("/api/time") }
    }

    public var party: Party? { view?.party }
    public var invitations: [PartyInvitation] { view?.invitations ?? [] }

    public func stop() {
        volumeTask?.cancel()
        if party != nil { exit() }
        (view, epoch, seq, pastEpochs) = (nil, nil, -1, [])
    }

    /// Whether this app has seen what the server knows. Servers before the party mode do not say.
    public func isCurrent(_ answer: AliveAnswer) -> Bool {
        guard let known = answer.partySeq else { return true }
        return answer.epoch == epoch && seq >= known
    }

    /// The state from an event or an answer.
    public func receive(_ new: PartyView) {
        if new.epoch != epoch {
            if pastEpochs.contains(new.epoch) { return }
            if let epoch { pastEpochs.insert(epoch) }
            epoch = new.epoch
            clock.expect(epoch: new.epoch)
        } else if new.seq < seq {
            return
        }
        seq = new.seq
        let before = party
        view = new
        guard let party = new.party else {
            if before == nil { return }
            exit()
            if !leaving { onMessage(.ended) }
            return
        }
        if before?.id != party.id { enter() }
        anchor = (party.startAtMs.map { party.nowMs - $0 } ?? Double(party.positionMs), ServerClock.local)
        if party.queueRevision != queueRevision { loadQueue() }
        show(party)
    }

    private func enter() {
        session.hold(self)
        queueRevision = nil
        entries = []
        var state = PlayState()
        state.seeks = model.seeks + 1
        model.state = state
        model.durationMs = 0
        model.role = .party
        model.target = nil
        model.pendingTarget = nil
        model.waitingForNetwork = false
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                guard let self, !Task.isCancelled else { return }
                if self.model.isPlaying { self.model.positionMs = self.position }
            }
        }
    }

    private func exit() {
        ticker?.cancel()
        ticker = nil
        silence()
        queueRevision = nil
        entries = []
        session.hold(nil)
    }

    private func silence() {
        speaking = false
        clock.stop()
        onTimeline(nil)
    }

    private func loadQueue() {
        guard !loadingQueue else { return }
        loadingQueue = true
        Task {
            defer { loadingQueue = false }
            // When it is not reachable, the next event or the state after connecting again tries it once more.
            while let party, party.queueRevision != queueRevision {
                guard let answer: PartyQueue = try? await transport.get("/api/party/queue"),
                    let now = self.party, now.id == party.id
                else { return }
                queueRevision = answer.queueRevision
                entries = answer.entries
                show(now)
                // Newer than the last event: that one is on its way.
                if answer.queueRevision > now.queueRevision { return }
            }
        }
    }

    /// Make the player and the speaker follow the party.
    private func show(_ party: Party) {
        var state = model.state
        state.queue = entries.map(\.track)
        state.queued = entries.indices.filter { entries[$0].addedBy != nil }
        state.index = entries.firstIndex { $0.id == party.entryId } ?? -1
        state.isPlaying = party.isPlaying
        state.shuffle = party.shuffle ?? false
        state.repeat = party.repeat ?? .off
        state.positionMs = position
        model.state = state
        model.durationMs = party.durationMs ?? 0
        let mine = party.speakers.contains { $0.kind == "client" && $0.id == clientId }
        if mine {
            speaking = true
            clock.start()
            onTimeline(timeline(party))
        } else if speaking {
            silence()
        }
        model.changed()
    }

    private func timeline(_ party: Party) -> PartyTimeline? {
        func item(_ id: Int?) -> PartyTimeline.Item? {
            entries.first { $0.id == id }.map { PartyTimeline.Item(entryId: $0.id, track: $0.track) }
        }
        guard let current = item(party.entryId) else { return nil }
        return PartyTimeline(
            item: current, durationMs: party.durationMs.map(Double.init),
            playing: party.isPlaying && party.startAtMs != nil, startAtMs: party.startAtMs ?? 0,
            overlapMs: party.overlapMs ?? 0, next: item(party.nextEntryId))
    }

    private var position: Int {
        let passed = party?.isPlaying == true ? ServerClock.local - anchor.at : 0
        return Int(min(max(0, anchor.positionMs + passed), party?.durationMs.map(Double.init) ?? .infinity))
    }

    // MARK: - Requests

    public func change(_ method: String, _ path: String, _ body: [String: Any] = [:]) async throws {
        try await request(method, path, body)
    }

    @discardableResult
    private func request(_ method: String, _ path: String, _ body: [String: Any]) async throws -> PartyView {
        let data = body.isEmpty && method != "POST" ? nil : try JSONSerialization.data(withJSONObject: body)
        let answer = try Json.decode(PartyView.self, from: try await transport.send(method, "/api/party" + path, body: data))
        receive(answer)
        return answer
    }

    public func start(open: Bool) async throws {
        try await change("POST", "", ["public": open])
    }

    /// Leave the party, or end it for everybody.
    public func leave(forAll: Bool = false) async throws {
        leaving = true
        defer { leaving = false }
        try await change(forAll ? "DELETE" : "POST", forAll ? "" : "/leave")
    }

    public func accept(_ invitation: PartyInvitation) async throws {
        if party != nil { try await leave() }
        try await change("POST", "/invitations/\(escaped(invitation.partyId))/accept")
    }

    public func decline(_ invitation: PartyInvitation) async throws {
        try await change("POST", "/invitations/\(escaped(invitation.partyId))/decline")
    }

    /// Switch a device on or off as a speaker.
    public func setSpeaker(kind: String, id: String, on: Bool) async throws {
        try await change("PUT", "/speakers", ["kind": kind, "id": id, "on": on])
    }

    public func setSpeaking(_ on: Bool) async throws {
        try await setSpeaker(kind: "client", id: clientId, on: on)
    }

    public func setVolume(_ speaker: PartySpeaker, _ volume: Double) {
        if let at = view?.party?.speakers.firstIndex(where: { $0.kind == speaker.kind && $0.id == speaker.id }) {
            view?.party?.speakers[at].volume = volume
        }
        volumeTask?.cancel()
        volumeTask = Task {
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled else { return }
            let body: [String: Any] = ["kind": speaker.kind, "id": speaker.id, "volume": volume]
            guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }
            _ = try? await transport.send("PUT", "/api/party/speakers/volume", body: data)
        }
    }

    /// Returns how many songs were added, or nil when the server refused.
    @discardableResult
    private func send(_ command: [String: Any]) async -> Int? {
        do {
            return try await request("POST", "/command", ["command": command]).added ?? 0
        } catch {
            onMessage(.failed(error as? APIError ?? .offline))
            // What was shown in advance did not happen.
            queueRevision = nil
            if let now: PartyView = try? await transport.get("/api/party") { receive(now) }
            return nil
        }
    }

    // MARK: - Actions of the player

    private func command(_ type: String, _ fields: [String: Any] = [:]) {
        Task { await send(fields.merging(["type": type]) { first, _ in first }) }
    }

    /// Two people who skip at once name the same entry and skip one song.
    private func onCurrent(_ type: String, _ fields: [String: Any] = [:]) {
        guard let id = party?.entryId else { return }
        command(type, fields.merging(["entry_id": id]) { first, _ in first })
    }

    func add(_ tracks: [Track], atFront: Bool = false) {
        let ready = tracks.filter(\.isReady)
        guard let first = ready.first else { return }
        Task {
            let ids = ready.prefix(QueueRules.maxQueue).map(\.id)
            guard let added = await send(["type": "add", "track_ids": ids, "at_front": atFront]) else { return }
            onMessage(added == 0 ? .notAdded : added == 1 ? .added(title: first.title) : .addedMany(added))
        }
    }

    func play() {
        Task {
            guard let party, !party.isPlaying else { return }
            if party.speakers.isEmpty {
                // Nobody would hear it otherwise.
                do { try await setSpeaking(true) } catch {
                    onMessage(.failed(error as? APIError ?? .offline))
                    return
                }
            }
            await send(["type": "play"])
        }
    }

    func pause() { command("pause") }
    func next() { onCurrent("next") }
    func previous() { onCurrent("previous") }

    func seek(toMs position: Int) {
        anchor = (Double(max(0, position)), ServerClock.local)
        model.positionMs = max(0, position)
        onCurrent("seek", ["position_ms": max(0, position)])
    }

    func jump(to index: Int) {
        if entries.indices.contains(index) { command("jump", ["entry_id": entries[index].id]) }
    }

    func remove(at index: Int) {
        guard entries.indices.contains(index), index > model.index, let party else { return }
        let id = entries.remove(at: index).id
        show(party)
        command("remove", ["entry_id": id])
    }

    func move(from: Int, to: Int) {
        guard from != to, entries.indices.contains(from), entries.indices.contains(to), min(from, to) > model.index,
            let party
        else { return }
        let (id, target) = (entries[from].id, entries[to].id)
        entries.insert(entries.remove(at: from), at: to)
        show(party)
        command("move", ["entry_id": id, "to_entry_id": target])
    }

    // The commands name the new state, so that two people who press at once do not cancel each other.
    func setShuffle(_ on: Bool) { command("shuffle", ["on": on]) }
    func setRepeat(_ mode: RepeatMode) { command("repeat", ["mode": mode.rawValue]) }

    /// For everybody in the party; 0 is off.
    public func setCrossfade(seconds: Int) { command("crossfade", ["seconds": seconds]) }

    func clear(_ part: QueueRules.Part) { command("clear", ["part": part.rawValue]) }
}
