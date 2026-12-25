/// What has to be on the device: downloaded playlists, albums, single tracks and liked songs.
import Foundation

public struct OfflineSource: Codable, Hashable, Identifiable, Sendable {
    /// `liked`, or `playlist:{id}`, `album:{id}` and `track:{id}`.
    public var id: String
    public var name: String
    public var tracks: [Track]
    /// What the pages show of it without a connection; missing until the first refresh.
    public var playlist: Playlist?
    public var album: Album?

    public init(id: String, name: String, tracks: [Track], playlist: Playlist? = nil, album: Album? = nil) {
        self.id = id
        self.name = name
        self.tracks = tracks
        self.playlist = playlist
        self.album = album
    }

    public init(track: Track) {
        self.init(id: Self.track(track.id), name: track.title, tracks: [track])
    }

    public init(_ detail: PlaylistDetail) {
        self.init(id: Self.playlist(detail.id), name: detail.name, tracks: detail.tracks, playlist: detail.playlist)
    }

    public init(_ detail: AlbumDetail) {
        self.init(id: Self.album(detail.id), name: detail.title, tracks: detail.tracks, album: detail.album)
    }

    public static let liked = "liked"
    public static func playlist(_ id: Int) -> String { "playlist:\(id)" }
    public static func album(_ id: Int) -> String { "album:\(id)" }
    public static func track(_ id: Int) -> String { "track:\(id)" }

    public var isSingle: Bool { id.hasPrefix("track:") }
    /// A playlist that the server does not know yet, see `ChangeOutbox`.
    public var isLocal: Bool { id.hasPrefix("playlist:-") }

    /// Asks the server what it contains now; an empty list of a single track means that the track is gone.
    public func refreshed(from transport: PlayerTransport) async throws -> OfflineSource {
        let number = id.drop { $0 != ":" }.dropFirst()
        if id == Self.liked { return OfflineSource(id: id, name: name, tracks: try await transport.get("/api/likes")) }
        if id.hasPrefix("album:") { return OfflineSource(try await transport.get("/api/albums/\(number)", as: AlbumDetail.self)) }
        if isSingle {
            let page: Page<Track> = try await transport.get("/api/tracks?ids=\(number)")
            return page.items.first.map(OfflineSource.init(track:)) ?? OfflineSource(id: id, name: name, tracks: [])
        }
        return OfflineSource(try await transport.get("/api/playlists/\(number)", as: PlaylistDetail.self))
    }

    var albumDetail: AlbumDetail? {
        album.map {
            AlbumDetail(
                id: $0.id, title: $0.title, year: $0.year, artist: $0.artist, coverYoutubeId: $0.coverYoutubeId,
                tracks: tracks, durationS: tracks.reduce(0) { $0 + ($1.durationS ?? 0) })
        }
    }

    var playlistDetail: PlaylistDetail? {
        playlist.map {
            PlaylistDetail(
                id: $0.id, name: $0.name, description: $0.description, visibility: $0.visibility, owner: $0.owner,
                trackCount: $0.trackCount, durationS: $0.durationS, coverYoutubeIds: $0.coverYoutubeIds,
                hasCustomCover: $0.hasCustomCover, followed: $0.followed, isOwner: $0.isOwner, canAdd: $0.canAdd,
                canReorder: $0.canReorder, createdAt: $0.createdAt, updatedAt: $0.updatedAt, lastPlayedAt: $0.lastPlayedAt,
                entries: entries(isOwner: $0.isOwner))
        }
    }

    /// Who added a song to a playlist of somebody else is not known here.
    private func entries(isOwner: Bool) -> [PlaylistEntry] {
        tracks.enumerated().map { PlaylistEntry(track: $1, position: $0, addedAt: $1.addedAt ?? "", canRemove: isOwner) }
    }
}

extension PlaylistDetail {
    var playlist: Playlist {
        Playlist(
            id: id, name: name, description: description, visibility: visibility, owner: owner, trackCount: trackCount,
            durationS: durationS, coverYoutubeIds: coverYoutubeIds, hasCustomCover: hasCustomCover, followed: followed,
            isOwner: isOwner, canAdd: canAdd, canReorder: canReorder, createdAt: createdAt, updatedAt: updatedAt,
            lastPlayedAt: lastPlayedAt)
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
