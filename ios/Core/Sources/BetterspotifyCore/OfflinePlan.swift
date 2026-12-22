/// What has to be on the device: downloaded playlists and liked songs (SPEC §5.1).
import Foundation

public struct OfflineSource: Codable, Hashable, Identifiable, Sendable {
    /// `playlist:{id}` or `liked`.
    public var id: String
    public var name: String
    public var tracks: [Track]

    public init(id: String, name: String, tracks: [Track]) {
        self.id = id
        self.name = name
        self.tracks = tracks
    }

    public static let liked = "liked"
    public static func playlist(_ id: Int) -> String { "playlist:\(id)" }

    /// Where the current tracks come from.
    public var path: String {
        id == Self.liked ? "/api/likes" : "/api/playlists/" + id.dropFirst("playlist:".count)
    }
}

public struct OfflinePlan: Codable, Equatable, Sendable {
    public var userId: Int
    public var sources: [OfflineSource] = []

    public init(userId: Int) {
        self.userId = userId
    }

    public func contains(_ id: String) -> Bool { sources.contains { $0.id == id } }

    public mutating func set(_ source: OfflineSource) {
        if let at = sources.firstIndex(where: { $0.id == source.id }) {
            sources[at] = source
        } else {
            sources.append(source)
        }
    }

    public mutating func remove(_ id: String) {
        sources.removeAll { $0.id == id }
    }

    /// Every wanted track once, in the order of the sources.
    public var wanted: [Track] {
        var seen: Set<String> = []
        return sources.flatMap(\.tracks).filter { $0.isReady && seen.insert($0.youtubeId).inserted }
    }

    public func missing(stored: Set<String>) -> [Track] {
        wanted.filter { !stored.contains($0.youtubeId) }
    }

    /// Files that belong to no source any more.
    public func unwanted(stored: Set<String>) -> Set<String> {
        stored.subtracting(wanted.map(\.youtubeId))
    }
}
