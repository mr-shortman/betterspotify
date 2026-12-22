/// What the player actions do to the queue: the rules of `frontend/src/player/store.ts` and `queue_rules.py`. All
/// three run the cases of `shared/queue-cases.json`; change them together.
import Foundation

/// The shared part of the session as this app sees it.
public struct PlayState: Equatable, Sendable {
    public var queue: [Track] = []
    public var originalQueue: [Track]?
    public var index = -1
    public var context = PlayerContext()
    public var isPlaying = false
    public var positionMs = 0
    public var shuffle = false
    public var `repeat` = RepeatMode.off
    /// Counts the starts of a track and the jumps in it, so that the engine sees them also when nothing else changed.
    public var seeks = 0

    public init() {}

    public var current: Track? { queue.indices.contains(index) ? queue[index] : nil }
}

public struct QueueRules {
    public static let maxQueue = 1000
    static let keepBefore = 100
    static let restartAfterMs = 3000

    /// Ready, and reachable now: online or downloaded.
    var isPlayable: (Track) -> Bool
    var online: Bool
    var random: () -> Double

    public init(
        online: Bool = true, isPlayable: @escaping (Track) -> Bool = { $0.isReady },
        random: @escaping () -> Double = { Double.random(in: 0..<1) }
    ) {
        self.online = online
        self.isPlayable = isPlayable
        self.random = random
    }

    // MARK: Filling the queue

    public func playContext(_ state: inout PlayState, tracks: [Track], index: Int, context: PlayerContext) {
        let playable = tracks.filter(isPlayable)
        if playable.isEmpty && !online { return }
        var start = -1
        if tracks.indices.contains(index) {
            start = playable.firstIndex { $0.id == tracks[index].id } ?? -1
        }
        if start < 0 { start = min(max(index, 0), playable.count - 1) }
        begin(&state, playable, start)
        state.context = context
    }

    public func playNext(_ state: inout PlayState, tracks: [Track]) {
        let ready = tracks.filter(\.isReady)
        if ready.isEmpty { return }
        if state.queue.isEmpty { return begin(&state, ready, 0) }
        if state.shuffle, let original = state.originalQueue {
            let at = state.current.map { current in max(0, find(original, current.id)) } ?? state.index
            state.originalQueue = Self.limit(insert(ready, into: original, after: at), at).queue
        }
        (state.queue, state.index) = Self.limit(insert(ready, into: state.queue, after: state.index), state.index)
    }

    public func addToQueue(_ state: inout PlayState, tracks: [Track]) {
        let ready = tracks.filter(\.isReady)
        if ready.isEmpty { return }
        if state.queue.isEmpty { return begin(&state, ready, 0) }
        if state.shuffle, let original = state.originalQueue {
            state.originalQueue = Self.limit(original + ready, find(original, state.current?.id)).queue
        }
        (state.queue, state.index) = Self.limit(state.queue + ready, state.index)
    }

    private func begin(_ state: inout PlayState, _ tracks: [Track], _ index: Int) {
        (state.queue, state.index) = Self.limit(tracks, index)
        state.originalQueue = nil
        state.shuffle = false
        state.isPlaying = !tracks.isEmpty
        restart(&state)
    }

    // MARK: Changing the queue

    public func setShuffle(_ state: inout PlayState, _ on: Bool) {
        if on == state.shuffle { return }
        state.shuffle = on
        if on {
            state.originalQueue = state.queue
            state.queue = shuffled(state.queue, after: state.index)
            return
        }
        let original = state.originalQueue ?? state.queue
        let index = find(original, state.current?.id)
        state.index = index >= 0 ? index : min(max(state.index, -1), original.count - 1)
        state.queue = original
        state.originalQueue = nil
    }

    /// Only entries after the current one can be moved.
    public func move(_ state: inout PlayState, from: Int, to: Int) {
        let movable = max(0, state.index + 1)..<max(state.queue.count, state.index + 1, 0)
        guard from != to, movable.contains(from), movable.contains(to) else { return }
        state.queue.insert(state.queue.remove(at: from), at: to)
    }

    public func remove(_ state: inout PlayState, at index: Int) {
        guard state.queue.indices.contains(index), index != state.index else { return }
        let removed = state.queue.remove(at: index)
        if index < state.index { state.index -= 1 }
        if let at = state.originalQueue?.firstIndex(where: { $0.id == removed.id }) {
            state.originalQueue?.remove(at: at)
        }
    }

    /// Drops everything after the current entry.
    public func clearUpcoming(_ state: inout PlayState) {
        let queue = Array(state.queue.prefix(state.index + 1))
        if queue.count == state.queue.count { return }
        let kept = Set(queue.map(\.id))
        state.queue = queue
        state.originalQueue = state.originalQueue?.filter { kept.contains($0.id) }
    }

    // MARK: Moving in it

    public func jump(_ state: inout PlayState, to index: Int) {
        guard state.queue.indices.contains(index) else { return }
        state.index = index
        state.isPlaying = true
        restart(&state)
    }

    public func play(_ state: inout PlayState) {
        if state.current != nil { state.isPlaying = true }
    }

    public func pause(_ state: inout PlayState) {
        state.isPlaying = false
    }

    public func next(_ state: inout PlayState) {
        if let index = nextIndex(state) ?? state.queue.firstIndex(where: isPlayable) {
            state.index = index
        } else {
            state.isPlaying = false
        }
        restart(&state)
    }

    public func previous(_ state: inout PlayState) {
        if state.positionMs <= Self.restartAfterMs && state.index > 0 { state.index -= 1 }
        restart(&state)
    }

    public func ended(_ state: inout PlayState) {
        if state.repeat == .one {
            state.isPlaying = true
        } else if let index = nextIndex(state) {
            state.index = index
        } else {
            // "Play" starts the last track again.
            state.isPlaying = false
        }
        restart(&state)
    }

    public func seek(_ state: inout PlayState, toMs position: Int) {
        state.positionMs = max(0, position)
        state.seeks += 1
    }

    /// What plays after the current track; without a connection only what is downloaded.
    public func nextIndex(_ state: PlayState) -> Int? {
        guard let base = following(state, state.index) else { return nil }
        if online { return base }
        var position: Int? = base
        for _ in state.queue {
            guard let at = position else { break }
            if isPlayable(state.queue[at]) { return at }
            position = following(state, at)
        }
        return base
    }

    // MARK: Helpers

    private func following(_ state: PlayState, _ index: Int) -> Int? {
        if index + 1 < state.queue.count { return index + 1 }
        return state.repeat == .all && !state.queue.isEmpty ? 0 : nil
    }

    private func restart(_ state: inout PlayState) {
        state.positionMs = 0
        state.seeks += 1
    }

    private func find(_ queue: [Track], _ id: Int?) -> Int {
        queue.firstIndex { $0.id == id } ?? -1
    }

    private func insert(_ tracks: [Track], into queue: [Track], after index: Int) -> [Track] {
        let at = min(max(0, index + 1), queue.count)
        return Array(queue[..<at]) + tracks + Array(queue[at...])
    }

    /// Fisher-Yates over everything after `index`.
    private func shuffled(_ queue: [Track], after index: Int) -> [Track] {
        let split = min(max(index, -1), queue.count - 1)
        var rest = Array(queue[(split + 1)...])
        for i in stride(from: rest.count - 1, to: 0, by: -1) {
            rest.swapAt(i, Int(random() * Double(i + 1)))
        }
        return Array(queue[...split]) + rest
    }

    static func limit(_ queue: [Track], _ index: Int) -> (queue: [Track], index: Int) {
        if queue.count <= maxQueue { return (queue, index) }
        let from = max(0, index - keepBefore)
        return (Array(queue[from..<min(queue.count, from + maxQueue)]), index - from)
    }
}
