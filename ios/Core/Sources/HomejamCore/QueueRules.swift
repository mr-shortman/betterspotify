/// What the player actions do to the queue: the rules of `frontend/src/player/store.ts` and `queue_rules.py`. All
/// three run the cases of `shared/queue-cases.json`; change them together.
///
/// The queue is one list in the order it plays. `queued` names the positions of the tracks the user put there; the
/// others come from the context (playlist, album, …). What is queued and has not played yet always stands right after
/// the current track.
import Foundation

/// The shared part of the session as this app sees it.
public struct PlayState: Equatable, Sendable {
    public var queue: [Track] = []
    /// The context before it was shuffled, without what the user queued.
    public var originalQueue: [Track]?
    /// Positions in `queue` of what the user queued, in ascending order.
    public var queued: [Int] = []
    public var index = -1
    public var context = PlayerContext()
    public var isPlaying = false
    public var positionMs = 0
    public var shuffle = false
    /// Only together with `shuffle`: the server adds songs that go with the playlist or the liked songs.
    public var smartShuffle = false
    public var `repeat` = RepeatMode.off
    /// Counts the starts of a track and the jumps in it, so that the engine sees them also when nothing else changed.
    public var seeks = 0

    public init() {}

    public var current: Track? { queue.indices.contains(index) ? queue[index] : nil }

    struct Entry {
        var track: Track
        var queued: Bool
    }

    var entries: [Entry] {
        let positions = Set(queued)
        return queue.enumerated().map { Entry(track: $1, queued: positions.contains($0)) }
    }

    /// The position after the queued tracks that come next.
    var queuedEnd: Int {
        let positions = Set(queued)
        var end = index + 1
        while end < queue.count, positions.contains(end) { end += 1 }
        return end
    }

    /// Ids of the tracks the smart shuffle added: neither queued nor part of the list.
    var suggested: Set<Int> {
        guard smartShuffle, let originalQueue else { return [] }
        let own = Set(originalQueue.map(\.id))
        return Set(entries.filter { !$0.queued && !own.contains($0.track.id) }.map(\.track.id))
    }

    mutating func set(_ entries: [Entry], index: Int) {
        queue = entries.map(\.track)
        queued = entries.indices.filter { entries[$0].queued }
        self.index = index
    }
}

/// Off, on, or with songs of the library that go with the list: these are added by the server.
public enum ShuffleMode: Sendable {
    case off, on, smart

    /// What the shuffle button shows for a list of this type.
    public init(shuffle: Bool, smart: Bool, in context: PlayerContext) {
        self = !shuffle ? .off : smart && context.takesSuggestions ? .smart : .on
    }

    /// What the shuffle button switches to.
    public func next(in context: PlayerContext) -> ShuffleMode {
        switch self {
        case .off: .on
        case .on: context.takesSuggestions ? .smart : .off
        case .smart: .off
        }
    }
}

extension PlayerContext {
    /// An album or an artist is complete as it is.
    var takesSuggestions: Bool { type == "playlist" || type == "liked" }
}

public struct QueueRules {
    /// What `clearUpcoming` drops.
    public enum Part: String, Codable, Sendable { case all, queued, context }

    private typealias Entry = PlayState.Entry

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

    /// What the user queued stays and plays after the first track of the new context. Shuffle stays on: the track at
    /// `index` begins and all others follow in any order. Only a radio has its own order.
    public func playContext(_ state: inout PlayState, tracks: [Track], index: Int, context: PlayerContext) {
        let playable = tracks.filter(isPlayable)
        if playable.isEmpty && !online { return }
        var start = -1
        if tracks.indices.contains(index) {
            start = playable.firstIndex { $0.id == tracks[index].id } ?? -1
        }
        if start < 0 { start = min(max(index, 0), playable.count - 1) }
        let entries = state.entries
        let end = min(state.queuedEnd, entries.count)
        let queued = Array(entries[min(state.index + 1, end)..<end])
        state.context = context
        if state.shuffle && context.type != PlayerContext.radio {
            let others = shuffled(playable.indices.filter { $0 != start }).prefix(max(0, Self.maxQueue - 1 - queued.count))
            let order: [Int] = playable.isEmpty ? [] : [start] + others
            let mixed = insert(queued, into: Self.context(order.map { playable[$0] }), at: 1)
            return begin(&state, mixed, mixed.isEmpty ? -1 : 0, original: order.sorted().map { playable[$0] })
        }
        let all = insert(queued, into: Self.context(playable), at: start + 1)
        begin(&state, all, start < 0 && !queued.isEmpty ? 0 : start, original: nil)
    }

    /// Where "Play" of a whole list begins: at its first track, or with shuffle at any.
    public func first(_ state: PlayState, of tracks: [Track]) -> Int {
        let positions = tracks.indices.filter { isPlayable(tracks[$0]) }
        return state.shuffle && !positions.isEmpty ? positions[Int(random() * Double(positions.count))] : 0
    }

    /// The radio of a track begins with the track; when it plays already it goes on where it is. The server adds the songs
    /// that follow. What the user queued stays.
    public func startRadio(_ state: inout PlayState, track: Track) {
        let isCurrent = state.current?.id == track.id
        let entries = state.entries
        let end = min(state.queuedEnd, entries.count)
        state.set(Self.context([track]) + entries[min(state.index + 1, end)..<end], index: 0)
        state.originalQueue = nil
        state.context = PlayerContext(type: PlayerContext.radio, id: track.id)
        state.isPlaying = true
        state.shuffle = false
        state.smartShuffle = false
        // Otherwise the first song would never end.
        state.repeat = .off
        if !isCurrent { restart(&state) }
    }

    public func playNext(_ state: inout PlayState, tracks: [Track]) {
        enqueue(&state, tracks, at: state.index + 1)
    }

    /// After what is already queued, before the context goes on.
    public func addToQueue(_ state: inout PlayState, tracks: [Track]) {
        enqueue(&state, tracks, at: state.queuedEnd)
    }

    private func enqueue(_ state: inout PlayState, _ tracks: [Track], at position: Int) {
        let added = tracks.filter(\.isReady).map { Entry(track: $0, queued: true) }
        if added.isEmpty { return }
        if state.queue.isEmpty { return begin(&state, added, 0, original: state.shuffle ? [] : nil) }
        let (entries, index) = Self.limit(insert(added, into: state.entries, at: position), state.index)
        state.set(entries, index: index)
    }

    /// `original` is the order of the context when it is shuffled.
    private func begin(_ state: inout PlayState, _ entries: [Entry], _ index: Int, original: [Track]?) {
        let (kept, start) = Self.limit(entries, index)
        state.set(kept, index: start)
        state.originalQueue = original
        state.shuffle = original != nil
        if original == nil { state.smartShuffle = false }
        state.isPlaying = !entries.isEmpty
        restart(&state)
    }

    // MARK: Changing the queue

    /// Only the context is shuffled, what is queued keeps its order and place.
    public func setShuffle(_ state: inout PlayState, _ mode: ShuffleMode) {
        let on = mode != .off
        if on == state.shuffle {
            if mode == .smart { state.smartShuffle = true }
            return
        }
        state.shuffle = on
        state.smartShuffle = mode == .smart
        let entries = state.entries
        let end = min(state.queuedEnd, entries.count)
        let ownOrder = entries.filter { !$0.queued }.map(\.track)
        if on {
            state.originalQueue = ownOrder
            state.set(Array(entries[..<end]) + shuffled(entries[end...].filter { !$0.queued }), index: state.index)
            return
        }
        let original = state.originalQueue ?? ownOrder
        let at = contextPosition(state, original)
        // A queued track or a suggestion that plays now is not part of the original order.
        let current = entries.indices.contains(state.index) ? entries[state.index] : nil
        let isLoose = current.map { now in now.queued || !original.contains { $0.id == now.track.id } } ?? false
        let first = min(isLoose ? state.index : state.index + 1, end)
        let all = insert(Array(entries[first..<end]), into: Self.context(original), at: at + 1)
        let (restored, index) = Self.limit(all, isLoose ? at + 1 : at)
        state.set(restored, index: index)
        state.originalQueue = nil
    }

    /// A suggestion of the smart shuffle was added to `list`; when that plays, the track is part of it from now on.
    public func acceptSuggestion(_ state: inout PlayState, _ trackId: Int, to list: PlayerContext) {
        guard state.context == list, state.suggested.contains(trackId), let original = state.originalQueue,
            let track = state.queue.first(where: { $0.id == trackId })
        else { return }
        // The end is where the playlist has it, too.
        state.originalQueue = (original + [track]).suffix(Self.maxQueue)
    }

    /// Only entries after the current one can be moved. An entry becomes queued or part of the context like the one
    /// whose place it takes.
    public func move(_ state: inout PlayState, from: Int, to: Int) {
        let movable = max(0, state.index + 1)..<max(state.queue.count, state.index + 1, 0)
        guard from != to, movable.contains(from), movable.contains(to) else { return }
        var entries = state.entries
        let queued = entries[to].queued
        var moved = entries.remove(at: from)
        if var original = state.originalQueue, queued != moved.queued {
            if !queued {
                original.insert(moved.track, at: contextPosition(state, original) + 1)
            } else if let at = original.firstIndex(where: { $0.id == moved.track.id }) {
                original.remove(at: at)
            }
            state.originalQueue = Array(original.prefix(Self.maxQueue))
        }
        moved.queued = queued
        entries.insert(moved, at: to)
        state.set(entries, index: state.index)
    }

    public func remove(_ state: inout PlayState, at index: Int) {
        guard state.queue.indices.contains(index), index != state.index else { return }
        var entries = state.entries
        let removed = entries.remove(at: index)
        state.set(entries, index: index < state.index ? state.index - 1 : state.index)
        if !removed.queued, let at = state.originalQueue?.firstIndex(where: { $0.id == removed.track.id }) {
            state.originalQueue?.remove(at: at)
        }
    }

    /// Drops what comes after the current entry: what the user queued, the rest of the context, or both.
    public func clearUpcoming(_ state: inout PlayState, _ part: Part = .all) {
        let entries = state.entries
        let end = min(state.queuedEnd, entries.count)
        var kept = Array(entries.prefix(part == .context ? end : state.index + 1))
        if part == .queued { kept += entries[end...] }
        if kept.count == entries.count { return }
        state.set(kept, index: state.index)
        if part == .queued { return }
        let ids = Set(kept.filter { !$0.queued }.map(\.track.id))
        state.originalQueue = state.originalQueue?.filter { ids.contains($0.id) }
    }

    // MARK: Moving in it

    /// When the entry belongs to the context, what is queued still comes next.
    public func jump(_ state: inout PlayState, to index: Int) {
        guard state.queue.indices.contains(index) else { return }
        let end = state.queuedEnd
        if (state.index..<end).contains(index) {
            state.index = index
        } else {
            let entries = state.entries
            let before = entries[..<index].filter { !$0.queued }
            let after = entries[(index + 1)...].filter { !$0.queued }
            let queued = Array(entries[(state.index + 1)..<end])
            state.set(before + [entries[index]] + queued + after, index: before.count)
        }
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
            goOn(&state, to: index)
        } else {
            state.isPlaying = false
        }
        restart(&state)
    }

    public func previous(_ state: inout PlayState) {
        if state.positionMs <= Self.restartAfterMs && state.index > 0,
            let index = state.queue[..<state.index].lastIndex(where: { online || isPlayable($0) })
        {
            state.index = index
        }
        restart(&state)
    }

    public func ended(_ state: inout PlayState) {
        if state.repeat == .one {
            state.isPlaying = true
        } else if let index = nextIndex(state) {
            goOn(&state, to: index)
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

    /// When the queue goes round, what was queued has played and is dropped, unless there is nothing else.
    private func goOn(_ state: inout PlayState, to index: Int) {
        let dropped = state.queued.filter { $0 != index }
        guard index < state.index, !dropped.isEmpty, state.queued.count < state.queue.count else {
            state.index = index
            return
        }
        let gone = Set(dropped)
        let kept = state.entries.enumerated().filter { !gone.contains($0.offset) }.map(\.element)
        state.set(kept, index: index - dropped.count { $0 < index })
    }

    /// Where the context stands in its original order; -1 when nothing of it has played. Suggestions of the smart
    /// shuffle have no place in it.
    private func contextPosition(_ state: PlayState, _ original: [Track]) -> Int {
        let own = Set(original.map(\.id))
        let played = state.entries.prefix(state.index + 1).last { !$0.queued && own.contains($0.track.id) }
        return original.firstIndex { $0.id == played?.track.id } ?? -1
    }

    private static func context(_ tracks: [Track]) -> [Entry] {
        tracks.map { Entry(track: $0, queued: false) }
    }

    private func following(_ state: PlayState, _ index: Int) -> Int? {
        if index + 1 < state.queue.count { return index + 1 }
        return state.repeat == .all && !state.queue.isEmpty ? 0 : nil
    }

    private func restart(_ state: inout PlayState) {
        state.positionMs = 0
        state.seeks += 1
    }

    private func insert(_ added: [Entry], into entries: [Entry], at position: Int) -> [Entry] {
        let at = min(max(0, position), entries.count)
        return Array(entries[..<at]) + added + Array(entries[at...])
    }

    /// Fisher-Yates.
    private func shuffled<T>(_ entries: [T]) -> [T] {
        var entries = entries
        for i in stride(from: entries.count - 1, to: 0, by: -1) {
            entries.swapAt(i, Int(random() * Double(i + 1)))
        }
        return entries
    }

    private static func limit(_ entries: [Entry], _ index: Int) -> ([Entry], Int) {
        if entries.count <= maxQueue { return (entries, index) }
        let from = max(0, index - keepBefore)
        return (Array(entries[from..<min(entries.count, from + maxQueue)]), index - from)
    }
}
