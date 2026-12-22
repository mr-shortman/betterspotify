/// Keeps the event stream of this app alive (SPEC §5.4, port of `frontend/src/events/stream.ts`): watches for silence,
/// answers the pings of the server and checks the stream whenever the app comes back.
import Foundation

@MainActor
public final class ServerStream {
    public struct Handlers {
        public var onEvent: @MainActor (ServerEvent) -> Void
        /// Whether the app has everything the server knows.
        public var isCurrent: @MainActor (AliveAnswer) -> Bool
        /// The server refused the login.
        public var onLoggedOut: @MainActor () -> Void
        public var onTrouble: @MainActor () -> Void

        public init(
            onEvent: @escaping @MainActor (ServerEvent) -> Void,
            isCurrent: @escaping @MainActor (AliveAnswer) -> Bool,
            onLoggedOut: @escaping @MainActor () -> Void, onTrouble: @escaping @MainActor () -> Void
        ) {
            self.onEvent = onEvent
            self.isCurrent = isCurrent
            self.onLoggedOut = onLoggedOut
            self.onTrouble = onTrouble
        }
    }

    static let silence: TimeInterval = 40
    static let reopenAfter: [Double] = [1, 2, 5, 10, 15]

    private let api: API
    private let path: @MainActor () -> String
    private let handlers: Handlers
    private var reader: Task<Void, Never>?
    private var watcher: Task<Void, Never>?
    private var reopening: Task<Void, Never>?
    /// Tells the connections apart: what an earlier one still does is ignored.
    private var generation = 0
    private var streamId: String?
    /// Wall clock: it goes on while the device sleeps.
    private var lastEventAt = Date.distantPast
    private var lastWakeAt = Date.distantPast
    private var errors = 0

    public init(api: API, path: @escaping @MainActor () -> String, handlers: Handlers) {
        self.api = api
        self.path = path
        self.handlers = handlers
    }

    public var running: Bool { watcher != nil }

    public func start() {
        guard watcher == nil else { return }
        open()
        watcher = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard let self, !Task.isCancelled else { return }
                if self.reopening == nil && self.silent { self.open() }
            }
        }
    }

    public func stop() {
        close()
        watcher?.cancel()
        watcher = nil
    }

    /// The app is in front again or got another network: is the stream still alive?
    public func wake(newNetwork: Bool = false) {
        guard running, Date().timeIntervalSince(lastWakeAt) > 1 else { return }
        lastWakeAt = Date()
        if newNetwork || reader == nil || streamId == nil || silent {
            open()
        } else {
            answer()
        }
    }

    private var silent: Bool { Date().timeIntervalSince(lastEventAt) > Self.silence }

    /// Connect again; the first event is the complete current state.
    private func open() {
        close()
        lastEventAt = Date()
        let generation = generation
        let messages = api.events(path())
        reader = Task { [weak self] in
            for await message in messages {
                guard let self, self.generation == generation else { return }
                switch message {
                case .event(let event): self.receive(event)
                case .closed(let status): self.closed(status)
                }
            }
        }
    }

    private func close() {
        generation += 1
        reader?.cancel()
        reader = nil
        reopening?.cancel()
        reopening = nil
        streamId = nil
    }

    private func receive(_ event: ServerEvent) {
        errors = 0
        lastEventAt = Date()
        if event.type == "sync", let sync = try? Json.decode(SyncEvent.self, from: Data(event.data.utf8)) {
            streamId = sync.streamId
        }
        handlers.onEvent(event)
        if event.type == "ping" { answer() }
    }

    private func closed(_ status: Int?) {
        if status == 401 {
            stop()
            handlers.onLoggedOut()
            return
        }
        handlers.onTrouble()
        errors += 1
        reopenLater()
    }

    private func reopenLater() {
        close()
        let delay = Self.reopenAfter[min(max(errors, 1), Self.reopenAfter.count) - 1] * Double.random(in: 0.8...1.2)
        reopening = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, !Task.isCancelled else { return }
            self.reopening = nil
            self.open()
        }
    }

    /// Tell the server that this app runs, and find out whether it missed something.
    private func answer() {
        guard let streamId else { return }
        let generation = generation
        Task { [weak self, api] in
            struct Body: Encodable { var streamId: String }
            let result: Result<AliveAnswer, Error>
            do {
                result = .success(try await api.post("/api/events/alive", Body(streamId: streamId)))
            } catch {
                result = .failure(error)
            }
            guard let self, self.generation == generation else { return }
            switch result {
            case .success(let answer):
                if self.handlers.isCurrent(answer) { return }
                // An event may arrive a moment later than the answer that already counts it.
                try? await Task.sleep(for: .seconds(1))
                if self.generation == generation && !self.handlers.isCurrent(answer) { self.open() }
            case .failure(let error as APIError) where error.status == 401:
                self.stop()
                self.handlers.onLoggedOut()
            case .failure(let error as APIError) where error.isTemporary:
                self.handlers.onTrouble()
                self.errors += 1
                self.reopenLater()
            case .failure:
                self.open()
            }
        }
    }
}

/// What the app knows of the data on the server: a version per topic (port of `frontend/src/events/topics.ts`).
public struct KnownVersions {
    private var epoch: String?
    private var versions: [String: Int] = [:]

    public init() {}

    /// The topics that changed while there was no stream; nil when the server restarted.
    public mutating func sync(epoch: String, versions: [String: Int]) -> Set<String>? {
        defer { (self.epoch, self.versions) = (epoch, versions) }
        if self.epoch == nil { return [] }
        if self.epoch != epoch { return nil }
        return Set(versions.filter { self.versions[$0.key] != $0.value }.keys)
    }

    /// `id` of an event: `topic:version`.
    public mutating func see(_ id: String) {
        let parts = id.split(separator: ":")
        guard parts.count == 2, let version = Int(parts[1]) else { return }
        versions[String(parts[0])] = max(versions[String(parts[0])] ?? 0, version)
    }

    public func isCurrent(_ answer: AliveAnswer) -> Bool {
        answer.epoch == epoch && answer.versions.allSatisfy { (versions[$0.key] ?? 0) >= $0.value }
    }
}
