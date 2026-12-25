/// Sort orders of playlists, the liked songs and the list of playlists. Port of `frontend/src/tracks/sortTracks.ts` and
/// `lib/sortChoice.ts`: sorting is a view of this device, on the server the list stays as it is.
import Foundation

public enum SortKey: String, CaseIterable, Sendable {
    /// The order in which the playlist was arranged.
    case custom
    case added, title, artist, album, duration
    /// Only for the list of playlists.
    case updated, played, created, name

    public enum Kind: Sendable { case date, text, duration }

    public var kind: Kind {
        switch self {
        case .added, .updated, .played, .created: .date
        case .duration: .duration
        case .custom, .title, .artist, .album, .name: .text
        }
    }

    /// The order the key starts with: the newest first, everything else from the beginning.
    var startsAscending: Bool { kind != .date }
}

public struct SortChoice: Equatable, Sendable {
    public var key: SortKey
    public var ascending: Bool

    public init(_ key: SortKey) {
        self.key = key
        ascending = key.startsAscending
    }

    /// Reads what `description` wrote; anything else is the first of `keys`.
    public init(_ text: String, keys: [SortKey]) {
        let parts = text.split(separator: " ")
        guard parts.count == 2, let key = SortKey(rawValue: String(parts[0])), keys.contains(key) else {
            self.init(keys[0])
            return
        }
        self.init(key)
        ascending = parts[1] == "asc"
    }

    public var description: String { "\(key.rawValue) \(ascending ? "asc" : "desc")" }

    private func inOrder(_ result: ComparisonResult) -> ComparisonResult {
        switch result {
        case .orderedSame: .orderedSame
        case .orderedAscending: ascending ? .orderedAscending : .orderedDescending
        case .orderedDescending: ascending ? .orderedDescending : .orderedAscending
        }
    }

    /// Missing values come last in both directions. Equal ones keep the order they have, so that an album stays in order.
    public func sorted(_ entries: [PlaylistEntry]) -> [PlaylistEntry] {
        if key == .custom { return entries }
        return stable(entries) { a, b in
            switch key {
            case .added: inOrder(compare(a.addedAt, b.addedAt))
            case .title: inOrder(text(a.track.title, b.track.title))
            case .artist:
                first(inOrder(text(a.track.artist.name, b.track.artist.name)), text(a.track.title, b.track.title))
            case .album: missingLast(a.track.album?.title, b.track.album?.title, text)
            case .duration: missingLast(a.track.durationS, b.track.durationS, compare)
            case .custom, .updated, .played, .created, .name: .orderedSame
            }
        }
    }

    /// The liked songs; the server sends the last liked one first.
    public func sorted(liked tracks: [Track]) -> [Track] {
        if key == .added { return ascending ? tracks.reversed() : tracks }
        return sorted(tracks.map { PlaylistEntry(track: $0) }).map(\.track)
    }

    public func sorted(_ lists: [Playlist]) -> [Playlist] {
        stable(lists) { a, b in
            switch key {
            case .name: inOrder(text(a.name, b.name))
            case .played: missingLast(a.lastPlayedAt, b.lastPlayedAt, compare)
            case .created: inOrder(compare(a.createdAt, b.createdAt))
            default: inOrder(compare(a.updatedAt, b.updatedAt))
            }
        }
    }

    private func missingLast<Value>(
        _ a: Value?, _ b: Value?, _ compare: (Value, Value) -> ComparisonResult
    ) -> ComparisonResult {
        guard let a, let b else {
            return a == nil && b == nil ? .orderedSame : a == nil ? .orderedDescending : .orderedAscending
        }
        return inOrder(compare(a, b))
    }

    private func first(_ a: ComparisonResult, _ b: ComparisonResult) -> ComparisonResult { a == .orderedSame ? b : a }

    /// Like a person would: without regard to case, and "Track 2" before "Track 10".
    private func text(_ a: String, _ b: String) -> ComparisonResult {
        a.compare(b, options: [.caseInsensitive, .diacriticInsensitive, .numeric])
    }

    /// Dates of the server have one format, so they compare as text.
    private func compare<Value: Comparable>(_ a: Value, _ b: Value) -> ComparisonResult {
        a == b ? .orderedSame : a < b ? .orderedAscending : .orderedDescending
    }

    private func stable<Item>(_ items: [Item], _ compare: (Item, Item) -> ComparisonResult) -> [Item] {
        items.enumerated().sorted { a, b in
            let result = compare(a.element, b.element)
            return result == .orderedSame ? a.offset < b.offset : result == .orderedAscending
        }
        .map(\.element)
    }
}

/// Answer to `POST /api/playlists/merge`.
public struct PlaylistMerge: Codable, Sendable {
    public var playlist: Playlist
    public var added: Int
    /// Tracks that were already there or in several of the merged playlists.
    public var skipped: Int
}
