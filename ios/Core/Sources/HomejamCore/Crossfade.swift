/// The numbers of the crossfade, the same as in `frontend/src/player/crossfade.ts`.
import Foundation

public enum Crossfade {
    /// What is left of a track after a seek may be too short for one.
    public static let minMs = 300

    /// How long two tracks overlap: at most a third of the shorter one, so that short tracks are still heard.
    public static func length(seconds: Int, durationMs: Int, nextDurationMs: Int) -> Int {
        guard seconds > 0, durationMs > 0 else { return 0 }
        let shorter = nextDurationMs > 0 ? min(durationMs, nextDurationMs) : durationMs
        return min(seconds * 1000, shorter / 3)
    }

    /// Volume factors at `progress` (0 to 1). Equal power: the sum sounds equally loud all the time.
    public static func gains(_ progress: Double) -> (outgoing: Double, incoming: Double) {
        let angle = min(1, max(0, progress)) * Double.pi / 2
        return (cos(angle), sin(angle))
    }
}
