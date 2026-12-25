/// What the player shows. Views read single properties, so a new position does not redraw a list of tracks.
import Foundation
import Observation

public enum PlayerRole: Sendable {
    /// This app makes the sound, or nobody does.
    case local
    /// Another device makes the sound and this app only controls it.
    case remote
    /// The player shows a party (`PartySync`); the own session waits.
    case party
}

/// Something the user should know about the active device.
public struct PlayerNotice: Equatable, Sendable {
    public var code: String
    public var name: String?
    public var key: String
}

@MainActor @Observable
public final class PlayerModel {
    public private(set) var queue: [Track] = []
    public private(set) var originalQueue: [Track]?
    /// Positions in `queue` of what the user queued.
    public private(set) var queued: [Int] = []
    public private(set) var index = -1
    public private(set) var context = PlayerContext()
    public private(set) var isPlaying = false
    public private(set) var shuffle = false
    public private(set) var smartShuffle = false
    /// Ids of the tracks the smart shuffle added.
    public private(set) var suggested: Set<Int> = []
    public private(set) var repeatMode = RepeatMode.off
    public internal(set) var positionMs = 0
    public internal(set) var durationMs = 0
    public internal(set) var role = PlayerRole.local
    /// The active device of the session, also when it is this one.
    public internal(set) var target: Target?
    /// The device that was asked to take over the music.
    public internal(set) var pendingTarget: Target?
    public internal(set) var notice: PlayerNotice?
    public internal(set) var waitingForNetwork = false
    /// Changes when the player has to jump to `positionMs`.
    @ObservationIgnored public private(set) var seeks = 0
    @ObservationIgnored private var listeners: [@MainActor () -> Void] = []

    public init() {}

    public var current: Track? { queue.indices.contains(index) ? queue[index] : nil }

    /// Where the current track came from; nil when the user queued it.
    public var source: PlayerContext? { queued.contains(index) ? nil : context }

    /// How many of `upcoming` the user queued; they come first.
    public var upcomingQueued: Int {
        let positions = Set(queued)
        var end = index + 1
        while end < queue.count, positions.contains(end) { end += 1 }
        return end - index - 1
    }

    /// What the shuffle button shows for this list.
    public func shuffleMode(in context: PlayerContext) -> ShuffleMode {
        ShuffleMode(shuffle: shuffle, smart: smartShuffle, in: context)
    }

    /// Whether the smart shuffle added this entry of the queue.
    public func isSuggestion(at position: Int) -> Bool {
        queue.indices.contains(position) && suggested.contains(queue[position].id) && !queued.contains(position)
    }

    public var upcoming: ArraySlice<Track> { index + 1 < queue.count ? queue[max(0, index + 1)...] : [] }

    /// Everything the queue rules work on. Not for views: reading it depends on all of it.
    var state: PlayState {
        get {
            var state = PlayState()
            state.queue = queue
            state.originalQueue = originalQueue
            state.queued = queued
            state.index = index
            state.context = context
            state.isPlaying = isPlaying
            state.positionMs = positionMs
            state.shuffle = shuffle
            state.smartShuffle = smartShuffle
            state.repeat = repeatMode
            state.seeks = seeks
            return state
        }
        set {
            if queue != newValue.queue { queue = newValue.queue }
            if originalQueue != newValue.originalQueue { originalQueue = newValue.originalQueue }
            if queued != newValue.queued { queued = newValue.queued }
            if index != newValue.index { index = newValue.index }
            if context != newValue.context { context = newValue.context }
            if isPlaying != newValue.isPlaying { isPlaying = newValue.isPlaying }
            if positionMs != newValue.positionMs { positionMs = newValue.positionMs }
            if shuffle != newValue.shuffle { shuffle = newValue.shuffle }
            if smartShuffle != newValue.smartShuffle { smartShuffle = newValue.smartShuffle }
            let added = newValue.suggested
            if suggested != added { suggested = added }
            if repeatMode != newValue.repeat { repeatMode = newValue.repeat }
            seeks = newValue.seeks
        }
    }

    /// Called after every change of the session, not for a running position.
    public func onChange(_ listener: @escaping @MainActor () -> Void) {
        listeners.append(listener)
    }

    func changed() {
        for listener in listeners { listener() }
    }

    func reset() {
        var empty = PlayState()
        empty.seeks = seeks + 1
        state = empty
        durationMs = 0
        role = .local
        target = nil
        pendingTarget = nil
        notice = nil
        waitingForNetwork = false
        changed()
    }

    /// Writes a like, or that a song of the radio stays, to a track that is in the queue.
    func updateTrack(_ trackId: Int, _ change: (inout Track) -> Void) {
        func update(_ list: [Track]) -> [Track] {
            list.map { track in
                var track = track
                if track.id == trackId { change(&track) }
                return track
            }
        }
        guard queue.contains(where: { $0.id == trackId }), update(queue) != queue else { return }
        queue = update(queue)
        originalQueue = originalQueue.map(update)
    }

    public func updateSource(_ trackId: Int, youtubeId: String, audio: SourceAudio?) {
        guard queue.contains(where: { $0.id == trackId && ($0.youtubeId != youtubeId || $0.sourceAudio != audio) }) else { return }
        updateTrack(trackId) {
            $0.youtubeId = youtubeId
            $0.sourceAudio = audio
        }
        changed()
    }

    public func dismissNotice() {
        notice = nil
    }
}
