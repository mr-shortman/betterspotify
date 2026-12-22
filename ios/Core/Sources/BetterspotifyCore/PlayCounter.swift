/// Counts listened time and says when a play counts (SPEC §4): at 30 s or half of the track. Port of
/// `frontend/src/player/history.ts`.
import Foundation

public struct Play: Codable, Equatable, Sendable {
    public var trackId: Int
    public var playedMs: Int
}

public struct PlayCounter {
    static let minPlayMs = 30_000
    /// A larger step is a jump and does not count.
    static let maxStepMs = 2000

    private var trackId: Int?
    private var durationMs = 0
    private var playedMs = 0
    private var lastMs = 0
    private var counted = false

    public init() {}

    /// A new play. With `takenOverAt` it began on another device: from the threshold on it was counted there.
    public mutating func start(_ track: Track, takenOverAt positionMs: Int = 0) {
        trackId = track.id
        durationMs = track.durationMs
        playedMs = positionMs
        lastMs = positionMs
        counted = positionMs >= threshold
    }

    public mutating func stop() {
        trackId = nil
    }

    /// Feed the position while playing; returns the play once it counts.
    public mutating func advance(toMs position: Int) -> Play? {
        guard let trackId, !counted else { return nil }
        let step = position - lastMs
        lastMs = position
        if step > 0 && step <= Self.maxStepMs { playedMs += step }
        guard playedMs >= threshold else { return nil }
        counted = true
        return Play(trackId: trackId, playedMs: playedMs)
    }

    private var threshold: Int {
        durationMs > 0 ? min(Self.minPlayMs, durationMs / 2) : Self.minPlayMs
    }
}

/// `10^(min(gain, 0) / 20)`: louder tracks are turned down, quieter ones are not boosted (SPEC §5).
public func normalizedVolume(gainDb: Double?, enabled: Bool) -> Double {
    enabled ? pow(10, min(gainDb ?? 0, 0) / 20) : 1
}
