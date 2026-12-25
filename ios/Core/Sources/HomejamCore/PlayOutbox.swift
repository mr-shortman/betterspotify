/// Plays on their way to the server (port of `frontend/src/player/playOutbox.ts`). One that does not arrive waits with
/// the time it was heard at. The server counts a play with the same time only once, so sending again is safe.
import Foundation

public struct WaitingPlay: Codable, Equatable, Sendable {
    public var trackId: Int
    public var playedMs: Int
    public var playedAt: String
    /// Where it came from; nil when the user queued it, and in plays stored before 2026-12-25.
    public var context: PlayerContext?
}

@MainActor
public final class PlayOutbox {
    /// As in `api/history.py`.
    static let maxBatch = 500
    /// Weeks of music without a connection; then the oldest ones go.
    static let maxWaiting = 5000

    private let transport: PlayerTransport
    private let save: @MainActor ([WaitingPlay]) -> Void
    private let now: @MainActor () -> Date
    private(set) var waiting: [WaitingPlay]
    private var sending = false

    public init(
        transport: PlayerTransport, waiting: [WaitingPlay] = [], now: @escaping @MainActor () -> Date = { Date() },
        save: @escaping @MainActor ([WaitingPlay]) -> Void = { _ in }
    ) {
        self.transport = transport
        self.waiting = waiting
        self.now = now
        self.save = save
    }

    public func send(_ play: Play, from source: PlayerContext? = nil) async {
        let time = now().formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        let play = WaitingPlay(trackId: play.trackId, playedMs: play.playedMs, playedAt: time, context: source)
        do {
            try await transport.run("POST", "/api/history", play)
        } catch {
            if Self.isTemporary(error) { change { $0.append(play) } }
        }
    }

    /// What does not arrive goes on waiting.
    public func sendWaiting() async {
        struct Batch: Encodable { var plays: [WaitingPlay] }
        guard !sending else { return }
        sending = true
        defer { sending = false }
        while !waiting.isEmpty {
            let plays = Array(waiting.prefix(Self.maxBatch))
            do {
                try await transport.run("POST", "/api/history/batch", Batch(plays: plays))
            } catch {
                // Refused for good: it would never get through and block the others.
                if Self.isTemporary(error) { return }
            }
            change { $0.removeAll(where: plays.contains) }
        }
    }

    private func change(_ edit: (inout [WaitingPlay]) -> Void) {
        edit(&waiting)
        waiting = waiting.suffix(Self.maxWaiting)
        save(waiting)
    }

    private static func isTemporary(_ error: Error) -> Bool {
        guard let error = error as? APIError else { return true }
        return error.isTemporary || error.status == 401 || error.status == 429
    }
}
