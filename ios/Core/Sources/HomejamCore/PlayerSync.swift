/// Connection between the player and the session on the server, port of `frontend/src/player/session.ts`.
/// Every action runs at once on the copy in `PlayerModel`; this class sends what changed, one request at a time, and
/// applies what other devices did.
import Foundation

/// The copy of the session on this device, for starts without a connection.
public struct LocalSession: Codable, Sendable {
    public var queue: [Track] = []
    public var originalQueue: [Track]?
    /// Copies of older versions of the app do not have it.
    public var queued: [Int]?
    public var index = -1
    public var context = PlayerContext()
    public var positionMs = 0
    public var shuffle = false
    /// Copies of older versions of the app do not have it.
    public var smartShuffle: Bool?
    public var `repeat` = RepeatMode.off
    /// Revision of the server this copy goes back to.
    public var revision: Int?
    public var changedOffline = false
}

@MainActor
public final class PlayerSync {
    public struct Settings {
        public var report: Duration = .seconds(10)
        public var retry: Duration = .seconds(5)
        /// The event stream brings the session at the start; after this time it is loaded instead.
        public var syncWait: Duration = .seconds(2)
        public init() {}
    }

    struct Action {
        var automatic = false
        var run: (inout PlayState, QueueRules) -> Void
    }

    /// What the server knows; a missing field is unknown and therefore always sent.
    private struct Base {
        var epoch: String?
        var seq = -1
        var revision: Int
        var positionRevision = -1
        var queueRevision: Int?
        var queue: [Int]?
        var originalQueue: [Int]??
        var queued: [Int]?
        var index: Int?
        var context: PlayerContext?
        var shuffle: Bool?
        var smartShuffle: Bool?
        var `repeat`: RepeatMode?
        var isPlaying: Bool?
    }

    private enum Phase {
        /// The session was not loaded yet; actions wait for it.
        case starting
        /// Every action is sent.
        case synced
        /// Contact was lost; the player goes its own way until the next session arrives.
        case offline
    }

    /// Smaller differences are not worth an audible jump.
    static let minJumpMs = 400
    static let volumeEcho: TimeInterval = 1

    public let model: PlayerModel
    private let transport: PlayerTransport
    private let clientId: String
    /// The same after every start of the app, unlike `clientId`.
    private let deviceId: String?
    private let connectivity: Connectivity
    private let settings: Settings
    /// Whether a track can be played without a connection.
    private let isDownloaded: @MainActor (Track) -> Bool
    private let save: @MainActor (LocalSession) -> Void
    private var local: LocalSession?

    private var started = false
    /// The party that takes the actions while the own session waits.
    private weak var party: PartySync?
    private var held = false
    /// The offline mode is about to begin: what the server says from now on is too late.
    private var parting = false
    private var phase = Phase.starting
    private var base: Base?
    private var activeIsMe = false
    private var pending: [Action] = []
    /// A pending action moved the position on purpose.
    private var positionSet = false
    private var dirty = false
    private var incoming: PlayerSession?
    private var needsLoad = false
    private var pumping = false
    private var transferring = false
    private var reporting = false
    private var reportAgain = false
    private var lastActionAt = Date()
    private var anchor = (positionMs: 0, at: Date())
    private var volumeSetAt = Date.distantPast
    private var volumeTask: Task<Void, Never>?
    private var retryTask: Task<Void, Never>?
    private var syncTask: Task<Void, Never>?
    private var tasks: [Task<Void, Never>] = []
    private var noticeKey: String?
    /// The last device that played as far as this app knows. Unlike `activeIsMe` it outlasts the sleep of the app.
    private var lastActive: Target?
    /// Sessions up to this revision do not know yet that the sound could not start.
    private var blockedRevision = -1
    /// The newest state that arrived, applied or not.
    private var epoch: String?
    private var seq = -1
    private var pastEpochs: Set<String> = []

    public init(
        model: PlayerModel, transport: PlayerTransport, clientId: String, deviceId: String? = nil,
        connectivity: Connectivity, local: LocalSession? = nil, settings: Settings = Settings(),
        isDownloaded: @escaping @MainActor (Track) -> Bool = { _ in false },
        save: @escaping @MainActor (LocalSession) -> Void = { _ in }
    ) {
        self.model = model
        self.transport = transport
        self.clientId = clientId
        self.deviceId = deviceId
        self.connectivity = connectivity
        self.local = local
        self.settings = settings
        self.isDownloaded = isDownloaded
        self.save = save
    }

    /// With `streamed` the event stream delivers the first session.
    public func start(streamed: Bool) {
        started = true
        if streamed && connectivity.online {
            syncTask = Task { [weak self, settings] in
                try? await Task.sleep(for: settings.syncWait)
                if !Task.isCancelled { self?.load() }
            }
        } else {
            needsLoad = true
        }
        tasks = [
            repeating(every: settings.report) { sync in
                if sync.activeIsMe && sync.model.isPlaying { await sync.report() }
                sync.saveLocal()
            },
            repeating(every: .milliseconds(500)) { $0.tick() },
        ]
        connectivity.onChange { [weak self] online in
            guard let self, self.started else { return }
            self.parting = false
            if online || self.syncTask != nil || self.phase == .starting { self.load() } else { self.goOffline() }
        }
        pump()
    }

    public func stop() {
        started = false
        for task in tasks + [volumeTask, retryTask, syncTask].compactMap({ $0 }) { task.cancel() }
        tasks = []
        model.reset()
    }

    private func repeating(every pause: Duration, _ run: @escaping @MainActor (PlayerSync) async -> Void) -> Task<Void, Never> {
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: pause)
                guard let self, !Task.isCancelled else { return }
                await run(self)
            }
        }
    }

    /// Whether this app is the active device of the session.
    public var active: Bool { activeIsMe }

    /// Whether the player shows what the server knows.
    public var isSynced: Bool { phase == .synced }

    /// Get the session again.
    public func load() {
        guard started, !held else { return }
        stopWaiting()
        needsLoad = true
        pump()
    }

    private func stopWaiting() {
        syncTask?.cancel()
        syncTask = nil
    }

    /// Remember the newest state; false for one that something newer has overtaken.
    @discardableResult
    private func note(_ session: PlayerSession) -> Bool {
        if session.epoch != epoch {
            if pastEpochs.contains(session.epoch) { return false }
            if let epoch { pastEpochs.insert(epoch) }
            epoch = session.epoch
            seq = session.seq
            return true
        }
        if session.seq < seq { return false }
        seq = session.seq
        return true
    }

    /// Whether this app has seen what the server knows. A running request brings its own answer.
    public func isCurrent(_ answer: AliveAnswer) -> Bool {
        if !started || held || pumping || transferring || reporting { return true }
        return answer.epoch == epoch && seq >= answer.seq
    }

    /// A session from an event or an answer.
    public func receive(_ session: PlayerSession) {
        guard started, !held, !parting, note(session), session.revision > blockedRevision else { return }
        stopWaiting()
        // Now and not when it is applied: the next session may replace this one before.
        showNotice(session)
        incoming = session
        pump()
    }

    /// A party begins, or ends with nil. Afterwards the own session is loaded again.
    func hold(_ party: PartySync?) {
        self.party = party
        guard held != (party != nil) else { return }
        held = party != nil
        pending = []
        positionSet = false
        incoming = nil
        activeIsMe = false
        stopWaiting()
        if held { return }
        base = nil
        phase = .starting
        model.reset()
        load()
    }

    /// The app goes to sleep without playing: the server should not wait for it. It stays in the list of devices.
    public func sleep() async {
        guard started, held || !(model.role == .local && model.isPlaying) else { return }
        if !held {
            phase = .offline
            activeIsMe = false
            saveLocal()
        }
        try? await run("POST", "/api/player/leave", ["client_id": clientId, "sleeping": true])
    }

    /// The user switches the offline mode on. The server gives this device up at once instead of after 45 s without a
    /// sign, and this app remembers that state, so that what is heard until it comes back counts as its successor.
    public func part() async {
        guard started, !held, !parting, phase == .synced else { return }
        await report()
        parting = true
        goOffline()
        do {
            try await run("POST", "/api/player/leave", ["client_id": clientId])
            let session: PlayerSession = try await transport.get("/api/player")
            guard parting, session.active == nil else { return }
            base?.revision = session.revision
            saveLocal()
        } catch {}  // The server notices by itself.
    }

    // MARK: - Actions of the user

    /// In a party a tap must not take the queue away from everybody: the song joins it.
    public func playContext(_ tracks: [Track], at index: Int = 0, context: PlayerContext) {
        if let party { return tracks.indices.contains(index) ? party.add([tracks[index]]) : () }
        record { $1.playContext(&$0, tracks: tracks, index: index, context: context) }
    }

    /// "Play" of a whole list. The track is chosen here and not in the recorded action, which may run again on a newer
    /// session and must not change to another track then.
    public func playAll(_ tracks: [Track], context: PlayerContext) {
        playContext(tracks, at: held ? 0 : rules.first(model.state, of: tracks), context: context)
    }

    /// The songs that follow have to be asked for in a second request, see `Account.startRadio`. A party has no radio.
    public func startRadio(_ track: Track) {
        if held { return }
        record { $1.startRadio(&$0, track: track) }
    }

    public func playNext(_ tracks: [Track]) {
        if let party { return party.add(tracks, atFront: true) }
        record { $1.playNext(&$0, tracks: tracks) }
    }

    public func addToQueue(_ tracks: [Track]) {
        if let party { return party.add(tracks) }
        record { $1.addToQueue(&$0, tracks: tracks) }
    }

    public func setShuffle(_ mode: ShuffleMode) {
        if let party { return party.setShuffle(mode != .off) }
        record { $1.setShuffle(&$0, mode) }
    }

    /// A suggestion of the smart shuffle was added to `list`.
    public func acceptSuggestion(_ trackId: Int, to list: PlayerContext) {
        if party == nil { record { $1.acceptSuggestion(&$0, trackId, to: list) } }
    }

    public func setRepeat(_ mode: RepeatMode) {
        if let party { return party.setRepeat(mode) }
        record { state, _ in state.repeat = mode }
    }

    public func move(from: Int, to: Int) {
        if let party { return party.move(from: from, to: to) }
        record { $1.move(&$0, from: from, to: to) }
    }

    public func remove(at index: Int) {
        if let party { return party.remove(at: index) }
        record { $1.remove(&$0, at: index) }
    }

    public func clearUpcoming(_ part: QueueRules.Part = .all) {
        if let party { return party.clear(part) }
        record { $1.clearUpcoming(&$0, part) }
    }

    public func jump(to index: Int) {
        if let party { return party.jump(to: index) }
        record { $1.jump(&$0, to: index) }
    }

    public func play() {
        if let party { return party.play() }
        record { $1.play(&$0) }
    }

    public func pause() {
        if let party { return party.pause() }
        record { $1.pause(&$0) }
    }

    public func toggle() { if model.isPlaying { pause() } else { play() } }
    public func next() {
        if let party { return party.next() }
        record { $1.next(&$0) }
    }

    public func previous() {
        if let party { return party.previous() }
        record { $1.previous(&$0) }
    }

    /// The track before, also when the current one has played for a while.
    public func previousTrack() {
        if let party { return party.jump(to: model.index - 1) }
        record { state, rules in
            state.positionMs = 0
            rules.previous(&state)
        }
    }

    public func seek(toMs position: Int) {
        if let party { return party.seek(toMs: position) }
        record { $1.seek(&$0, toMs: position) }
    }

    /// The track played to its end.
    public func ended() {
        if held { return }
        record(automatic: true) { $1.ended(&$0) }
    }

    /// The track cannot be played.
    public func skipBroken() {
        if held { return }
        record(automatic: true) { $1.next(&$0) }
    }


    /// What would play after the current track.
    public var nextTrack: Track? {
        let state = model.state
        if state.repeat == .one { return nil }
        return rules.nextIndex(state).map { state.queue[$0] }
    }

    /// The tracks a swipe leads to; `nil` where the queue ends.
    public var neighbors: (before: Track?, after: Track?) {
        let state = model.state
        guard state.queue.indices.contains(state.index) else { return (nil, nil) }
        let before = state.queue[..<state.index].last { connectivity.online || isPlayable($0) }
        let after = rules.nextIndex(state).flatMap { $0 == state.index ? nil : state.queue[$0] }
        return (before, after)
    }

    public func isPlayable(_ track: Track) -> Bool {
        track.isReady && (connectivity.online || isDownloaded(track))
    }

    private var rules: QueueRules {
        QueueRules(online: connectivity.online) { track in
            MainActor.assumeIsolated { self.isPlayable(track) }
        }
    }

    private func record(automatic: Bool = false, _ run: @escaping (inout PlayState, QueueRules) -> Void) {
        let action = Action(automatic: automatic, run: run)
        guard perform(action) else { return }
        if !automatic { lastActionAt = Date() }
        if phase == .offline {
            setDirty(true)
            return
        }
        pending.append(action)
        pump()
    }

    /// Apply the action to the player; false when it changed nothing the session knows.
    private func perform(_ action: Action) -> Bool {
        let before = model.state
        var after = before
        action.run(&after, rules)
        if after == before { return false }
        let sameTrack = before.current?.id == after.current?.id
        let moved = after.seeks != before.seeks || after.index != before.index || !sameTrack
        if moved { positionSet = true }
        if moved || before.isPlaying != after.isPlaying { setAnchor(after.positionMs) }
        if !sameTrack { model.durationMs = after.current?.durationMs ?? 0 }
        if moved { model.waitingForNetwork = false }
        model.state = after
        model.changed()
        return true
    }

    /// Move the music to another device, or here.
    public func transfer(kind: String, id: String) async throws {
        guard !transferring else { return }
        transferring = true
        if kind == "client" && id == clientId && model.role == .remote {
            // The sound starts while the server still answers.
            model.role = .local
            jump(toMs: model.positionMs)
        }
        defer {
            transferring = false
            pump()
        }
        do {
            let session: PlayerSession = try await send(
                "POST", "/api/player/transfer", ["kind": kind, "id": id, "client_id": clientId])
            lastActionAt = Date()
            incoming = nil
            receive(session)
        } catch {
            needsLoad = true
            throw error
        }
    }

    public func transferHere() async throws {
        try await transfer(kind: "client", id: clientId)
    }

    /// Another device wants the music to play here.
    public func acceptTransfer(_ transferId: String) async {
        guard started, !held else { return }
        // Too late or no connection: the music stays where it is and the server tells everyone.
        if let session: PlayerSession = try? await send(
            "POST", "/api/player/transfer/\(escaped(transferId))/accept", [:])
        {
            receive(session)
        }
    }

    /// Set the volume of the device that plays; the volume of the iPhone belongs to its buttons.
    public func setVolume(_ volume: Double) {
        guard model.role == .remote, model.target?.volume != nil else { return }
        volumeSetAt = Date()
        model.target?.volume = volume
        guard volumeTask == nil else { return }
        volumeTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(200))
            guard let self, !Task.isCancelled else { return }
            self.volumeTask = nil
            guard self.model.role == .remote, let volume = self.model.target?.volume else { return }
            do {
                try await self.run("PUT", "/api/player/volume", ["volume": volume])
            } catch {
                self.load()
            }
        }
    }

    /// `player_volume`: another device or the speaker itself changed the volume.
    public func receiveVolume(_ volume: Double?, seq: Int?) {
        self.seq = max(self.seq, seq ?? self.seq)
        guard !activeIsMe, Date().timeIntervalSince(volumeSetAt) > Self.volumeEcho else { return }
        model.target?.volume = volume
    }

    /// The system refused to start the sound, for example during a phone call.
    public func playBlocked() async {
        var state = model.state
        state.isPlaying = false
        model.state = state
        model.notice = PlayerNotice(code: "play_blocked", name: nil, key: randomId())
        model.changed()
        guard activeIsMe, phase == .synced, pending.isEmpty else {
            if phase == .synced { pending.append(Action { _, _ in }) }
            pump()
            return
        }
        blockedRevision = base?.revision ?? -1
        do {
            let session: PlayerSession = try await send("POST", "/api/player/blocked", ["client_id": clientId])
            blockedRevision = -1
            receive(session)
        } catch {
            blockedRevision = -1
            load()
        }
    }

    // MARK: - What the engine reports

    public func setPosition(ms: Int) {
        guard model.role == .local, model.positionMs != ms else { return }
        model.positionMs = ms
    }

    public func setDuration(ms: Int) {
        guard model.role == .local, model.durationMs != ms else { return }
        model.durationMs = ms
    }

    public func setWaiting(_ waiting: Bool) {
        if model.waitingForNetwork != waiting { model.waitingForNetwork = waiting }
    }

    public func tracksFailed() {
        pause()
        model.notice = PlayerNotice(code: "tracks_failed", name: nil, key: randomId())
    }

    /// The offline mode is on, and neither this track nor one after it is on the device.
    public func notDownloaded() {
        pause()
        model.notice = PlayerNotice(code: "not_downloaded", name: nil, key: randomId())
    }

    public func setLiked(_ trackId: Int, _ liked: Bool) {
        model.updateTrack(trackId) { $0.liked = liked }
    }

    /// A song of the radio stays in the library.
    public func setKept(_ trackId: Int) {
        model.updateTrack(trackId) { $0.temporary = false }
    }

    /// Tell the server where the sound is. The answer repairs events that were missed.
    public func report() async {
        guard activeIsMe, phase == .synced, !held, let base else { return }
        if reporting {
            reportAgain = true
            return
        }
        reporting = true
        do {
            let session: PlayerSession = try await send(
                "POST", "/api/player/progress",
                [
                    "client_id": clientId, "position_revision": base.positionRevision,
                    "position_ms": model.positionMs,
                    "duration_ms": model.durationMs > 0 ? model.durationMs : NSNull(),
                    "is_playing": model.isPlaying && !model.waitingForNetwork, "volume": NSNull(),
                ])
            receive(session)
        } catch let error as APIError where error.code == "not_active" {
            goOffline()
            load()
        } catch {}
        reporting = false
        if reportAgain {
            reportAgain = false
            await report()
        }
    }

    private func setAnchor(_ positionMs: Int) {
        anchor = (positionMs, Date())
    }

    /// While another device plays, the position shown here runs on by itself.
    private func tick() {
        guard model.role == .remote, model.isPlaying else { return }
        let position = anchor.positionMs + Int(Date().timeIntervalSince(anchor.at) * 1000)
        model.positionMs = model.durationMs > 0 ? min(position, model.durationMs) : position
    }

    // MARK: - Synchronization

    private func pump() {
        guard !pumping, !transferring, !held, !parting else { return }
        pumping = true
        Task {
            do {
                while started && !transferring && !held && !parting {
                    if needsLoad {
                        needsLoad = false
                        let session: PlayerSession = try await transport.get("/api/player")
                        // An event may have overtaken this answer.
                        if note(session) { incoming = session }
                    } else if let session = incoming, phase != .synced || pending.isEmpty {
                        incoming = nil
                        try await handle(session)
                    } else if !pending.isEmpty && phase == .synced {
                        try await sendPending()
                    } else {
                        break
                    }
                }
            } catch {
                contactLost(error)
            }
            pumping = false
            // A party that ended meanwhile left something to load.
            if started && !held && needsLoad { pump() }
        }
    }

    private func contactLost(_ error: Error) {
        guard started, !held else { return }
        if !pending.isEmpty {
            pending = []
            setDirty(true)
        }
        if phase == .starting { restore() }
        goOffline()
        let code = (error as? APIError)?.code
        if code == "not_authenticated" { return }
        if code == "offline" { Task { await connectivity.check() } }
        guard retryTask == nil else { return }
        retryTask = Task { [weak self, settings] in
            try? await Task.sleep(for: settings.retry)
            guard let self, !Task.isCancelled else { return }
            self.retryTask = nil
            if self.phase == .offline && self.connectivity.online { self.load() }
        }
    }

    /// Show the copy of the last session, paused.
    private func restore() {
        guard let local, model.queue.isEmpty else { return }
        var state = PlayState()
        state.queue = local.queue
        state.originalQueue = local.originalQueue
        state.queued = local.queued ?? []
        state.index = local.index
        state.context = local.context
        state.positionMs = local.positionMs
        state.shuffle = local.shuffle
        state.smartShuffle = local.smartShuffle ?? false
        state.repeat = local.repeat
        state.seeks = model.seeks + 1
        model.state = state
        model.durationMs = state.current?.durationMs ?? 0
        model.changed()
    }

    /// Without the server this app only plays for itself. A remote control keeps what it showed, paused.
    private func goOffline() {
        guard started, !held else { return }
        if phase == .starting && base == nil {
            base = Base(revision: local?.revision ?? -1)
            if local?.changedOffline == true { dirty = true }
        }
        phase = .offline
        if !pending.isEmpty {
            pending = []
            setDirty(true)
        }
        if model.role == .remote {
            var state = model.state
            state.isPlaying = false
            state.seeks += 1
            model.role = .local
            model.target = nil
            model.state = state
            base?.isPlaying = false
            model.changed()
        }
        model.pendingTarget = nil
    }

    private func setDirty(_ value: Bool) {
        dirty = value
        saveLocal()
    }

    /// Remember the session for a start without a connection.
    public func saveLocal() {
        guard started, !held, phase != .starting, let base else { return }
        let state = model.state
        save(
            LocalSession(
                queue: state.queue, originalQueue: state.originalQueue, queued: state.queued, index: state.index,
                context: state.context, positionMs: state.positionMs, shuffle: state.shuffle,
                smartShuffle: state.smartShuffle, repeat: state.repeat, revision: base.revision,
                changedOffline: dirty))
    }

    private func isMe(_ session: PlayerSession) -> Bool {
        session.active?.kind == "client" && session.active?.id == clientId
    }

    private func handle(_ session: PlayerSession) async throws {
        // An answer that was adopted meanwhile may be newer.
        if let base, phase == .synced, session.epoch == base.epoch, session.seq < base.seq { return }
        if phase == .starting { return try await begin(session) }
        let playing = model.role == .local && model.isPlaying
        if phase == .synced {
            // Playing although nobody is active: the server restarted or missed the reports.
            if playing && session.active == nil { try await claim() } else { try await apply(session) }
            return
        }
        let me = isMe(session)
        let known = session.revision == base?.revision
        if playing && (!me || (dirty && !known)) {
            try await claim()
        } else if dirty && known && (me || session.active == nil) {
            try await sendOfflineChanges(session)
        } else {
            try await apply(session)
        }
    }

    /// The first session after opening the app.
    private func begin(_ session: PlayerSession) async throws {
        if !pending.isEmpty {
            // Tapped before the session was known: do it on the active device.
            try await rebase(session, [])
            return
        }
        if let local, local.changedOffline, local.revision == session.revision, session.active == nil {
            restore()
            try await sendOfflineChanges(session)
            return
        }
        try await apply(session)
    }

    private func sendOfflineChanges(_ session: PlayerSession) async throws {
        if phase == .starting || base == nil {
            base = Base(
                epoch: session.epoch, seq: session.seq, revision: session.revision,
                positionRevision: session.positionRevision)
        }
        activeIsMe = isMe(session)
        phase = .synced
        positionSet = true
        do {
            try await patch(automatic: false)
        } catch let error as APIError where !error.isTemporary {
            needsLoad = true  // Someone else was faster: their session wins.
        }
        setDirty(false)
    }

    private func sendPending() async throws {
        let batch = pending
        pending = []
        let automatic = batch.allSatisfy(\.automatic)
        do {
            try await patch(automatic: automatic)
        } catch let error as APIError where error.code == "player_conflict" {
            let session: PlayerSession = try await transport.get("/api/player")
            let moved = session.positionRevision != base?.positionRevision
            try await rebase(session, automatic && moved ? [] : batch)
        } catch let error as APIError where error.code == "not_active" {
            goOffline()
            needsLoad = true
        } catch let error as APIError where !error.isTemporary && error.status >= 400 {
            // Refused: show what the server has.
            try await apply(try await transport.get("/api/player"))
        } catch {
            pending = batch + pending
            throw error
        }
    }

    private func changes(since base: Base, _ state: PlayState, positionMs: Int?) -> [String: Any] {
        var changes: [String: Any] = [:]
        let queue = state.queue.map(\.id)
        let original = state.originalQueue?.map(\.id)
        if base.queue != queue || base.queued != state.queued {
            changes["queue"] = queue
            changes["queued"] = state.queued
            changes["index"] = state.index
        }
        if base.originalQueue != .some(original) { changes["original_queue"] = original ?? NSNull() }
        if base.index != state.index { changes["index"] = state.index }
        if base.context != state.context { changes["context"] = Self.json(state.context) }
        if base.shuffle != state.shuffle { changes["shuffle"] = state.shuffle }
        if base.smartShuffle != state.smartShuffle { changes["smart_shuffle"] = state.smartShuffle }
        if base.repeat != state.repeat { changes["repeat"] = state.repeat.rawValue }
        if base.isPlaying != state.isPlaying { changes["is_playing"] = state.isPlaying }
        if let positionMs { changes["position_ms"] = positionMs }
        return changes
    }

    private static func json(_ context: PlayerContext) -> [String: Any] {
        ["type": context.type ?? NSNull(), "id": context.id ?? NSNull()]
    }

    /// Send the difference between the player and what the server knows.
    private func patch(automatic: Bool) async throws {
        guard let base else { return }
        let state = model.state
        let changes = changes(since: base, state, positionMs: positionSet ? state.positionMs : nil)
        positionSet = false
        if changes.isEmpty { return }
        let session: PlayerSession = try await send(
            "PATCH", "/api/player",
            [
                "client_id": clientId, "base_revision": base.revision, "automatic": automatic,
                "changes": changes,
            ])
        if session.revision != base.revision + 1 {
            // The server dropped deleted tracks or put a shuffled list in a better order: the result is not what was
            // sent. What the user does until that queue is here has to run on it.
            self.base = Self.base(state, session)
            self.base?.queueRevision = nil
            try await rebase(session, [])
            return
        }
        adopt(state, session)
    }

    private static func base(_ state: PlayState, _ session: PlayerSession) -> Base {
        Base(
            epoch: session.epoch, seq: session.seq, revision: session.revision,
            positionRevision: session.positionRevision, queueRevision: session.queueRevision,
            queue: state.queue.map(\.id), originalQueue: .some(state.originalQueue?.map(\.id)),
            queued: state.queued, index: state.index, context: state.context, shuffle: state.shuffle,
            smartShuffle: state.smartShuffle, repeat: state.repeat, isPlaying: state.isPlaying)
    }

    /// The server now has exactly `state`.
    private func adopt(_ state: PlayState, _ session: PlayerSession) {
        if held { return }
        note(session)
        let wasMe = activeIsMe
        base = Self.base(state, session)
        activeIsMe = isMe(session)
        phase = .synced
        showNotice(session)
        let role: PlayerRole = session.active != nil && !activeIsMe ? .remote : .local
        let cameBack = role == .local && model.role == .remote
        model.target = session.active
        model.pendingTarget = session.pending
        if role == .remote { model.durationMs = session.durationMs ?? 0 }
        model.role = role
        // The other device was gone, so "play" plays here.
        if cameBack { jump(toMs: model.positionMs) } else { model.changed() }
        setDirty(false)
        if activeIsMe && (state.isPlaying || !wasMe) { Task { await report() } }
    }

    private func jump(toMs position: Int) {
        var state = model.state
        state.positionMs = position
        state.seeks += 1
        model.state = state
        model.changed()
    }

    /// Load what others changed and repeat the user's actions once on top of it.
    private func rebase(_ session: PlayerSession, _ batch: [Action]) async throws {
        let waiting = pending
        pending = []
        positionSet = false
        let applied = try await apply(session, force: true)
        let actions = batch + waiting + pending
        pending = applied ? [] : actions
        guard applied, !actions.isEmpty else { return }
        for action in actions { _ = perform(action) }
        do {
            try await patch(automatic: actions.allSatisfy(\.automatic))
        } catch let error as APIError where !error.isTemporary {
            needsLoad = true
        } catch {
            pending = actions + pending
            throw error
        }
    }

    private func claim() async throws {
        let state = model.state
        pending = []
        positionSet = false
        let session: PlayerSession = try await send(
            "POST", "/api/player/claim",
            [
                "client_id": clientId,
                "action_age_ms": max(0, Int(Date().timeIntervalSince(lastActionAt) * 1000)),
                "is_playing": state.isPlaying, "position_ms": state.positionMs,
                "state": [
                    "queue": state.queue.map(\.id), "original_queue": state.originalQueue?.map(\.id) ?? NSNull(),
                    "queued": state.queued, "index": state.index, "context": Self.json(state.context),
                    "shuffle": state.shuffle, "smart_shuffle": state.smartShuffle,
                    "repeat": state.repeat.rawValue,
                ] as [String: Any],
            ])
        if isMe(session) && session.revision == session.positionRevision {
            adopt(state, session)
            return
        }
        base?.queueRevision = nil
        try await apply(session, force: true)
    }

    /// Make the player show `session`. False when newer news arrived while its queue was loading.
    @discardableResult
    private func apply(_ session: PlayerSession, force: Bool = false) async throws -> Bool {
        if held { return false }
        note(session)
        let me = isMe(session)
        let role: PlayerRole = session.active != nil && !me ? .remote : .local
        if role == .remote && model.role == .local {
            // Be silent at once, the queue may take a moment to load.
            model.role = role
            model.target = session.active
            model.changed()
        }
        var queues: (queue: [Track], original: [Track]?, queued: [Int])?
        if base?.queueRevision == nil || session.queueRevision != base?.queueRevision {
            queues = try await loadQueue(session)
            guard started, !held else { return false }
            if queues == nil {
                needsLoad = true
                return false
            }
            // Tapped while the queue was loading: that action belongs on top of this session.
            if !force && !pending.isEmpty {
                receive(session)
                return false
            }
        }

        var state = model.state
        let before = state.current
        let wasRemote = model.role == .remote
        if let queues { (state.queue, state.originalQueue, state.queued) = queues }
        state.index = session.index
        state.context = session.context
        state.shuffle = session.shuffle
        state.smartShuffle = session.smartShuffle ?? false
        state.repeat = session.repeat
        state.isPlaying = session.isPlaying
        let sameTrack = state.current != nil && state.current?.id == before?.id
        let jumped =
            wasRemote || !activeIsMe || session.positionRevision != base?.positionRevision || !sameTrack
        let seek =
            jumped && role == .local
            && (wasRemote || !sameTrack || abs(session.positionMs - state.positionMs) > Self.minJumpMs)
        let becameActive = me && !activeIsMe
        var target = session.active
        if let shown = model.target, shown.id == target?.id,
            Date().timeIntervalSince(volumeSetAt) < Self.volumeEcho
        {
            target?.volume = shown.volume
        }

        showNotice(session)
        phase = .synced
        activeIsMe = me
        positionSet = false
        if role == .remote || seek {
            setAnchor(session.positionMs)
            state.positionMs = session.positionMs
        }
        if seek { state.seeks += 1 }
        if role == .remote || !sameTrack {
            model.durationMs = session.durationMs ?? state.current?.durationMs ?? 0
        }
        if !sameTrack { model.waitingForNetwork = false }
        model.role = role
        model.target = target
        model.pendingTarget = session.pending
        model.state = state
        base = Self.base(state, session)
        model.changed()
        setDirty(false)
        if becameActive { Task { await report() } }
        return true
    }

    private func loadQueue(_ session: PlayerSession) async throws
        -> (queue: [Track], original: [Track]?, queued: [Int])?
    {
        let answer: PlayerQueue = try await transport.get("/api/player/queue")
        guard answer.queueRevision == session.queueRevision else { return nil }
        var known: [Int: Track] = [:]
        for track in model.queue + (model.originalQueue ?? []) + (local?.queue ?? []) { known[track.id] = track }
        var missing: [Int] = []
        for id in Set(answer.queue + (answer.originalQueue ?? [])) where known[id] == nil { missing.append(id) }
        for start in stride(from: 0, to: missing.count, by: 1000) {
            let ids = missing[start..<min(start + 1000, missing.count)].map(String.init).joined(separator: ",")
            let page: Page<Track> = try await transport.get("/api/tracks?ids=\(ids)")
            for track in page.items { known[track.id] = track }
        }
        let find = { (id: Int) in known[id] ?? Track.placeholder(id) }
        return (answer.queue.map(find), answer.originalQueue?.map(find), answer.queued ?? [])
    }

    private func showNotice(_ session: PlayerSession) {
        if let active = session.active { lastActive = active }
        let first = noticeKey == nil
        let key = "\(session.notice ?? ""):\(session.revision)"
        if key == noticeKey { return }
        noticeKey = key
        // Older than this start of the app, or this device already said it itself.
        guard !first, let code = session.notice, !(code == "play_blocked" && isMe(session)) else { return }
        if code == "target_lost" && lostMyself(session) { return }
        model.notice = PlayerNotice(code: code, name: session.noticeName, key: key)
    }

    /// The lost device is this one, and it is back; perhaps as a new process with another `clientId`.
    private func lostMyself(_ session: PlayerSession) -> Bool {
        guard let last = lastActive, last.kind == "client", last.name == session.noticeName else { return false }
        return last.id == clientId || (deviceId != nil && last.deviceId == deviceId)
    }

    private func send<T: Decodable>(_ method: String, _ path: String, _ body: [String: Any]) async throws -> T {
        let data = try JSONSerialization.data(withJSONObject: body)
        return try Json.decode(T.self, from: try await transport.send(method, path, body: data))
    }

    private func run(_ method: String, _ path: String, _ body: [String: Any]) async throws {
        _ = try await transport.send(method, path, body: try JSONSerialization.data(withJSONObject: body))
    }
}
