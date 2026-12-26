/// API types. Mirror of `frontend/src/lib/types.ts`, limited to the fields the app uses. Keys are converted from snake_case.
import Foundation

public struct UserRef: Codable, Hashable, Sendable {
    public var id: Int
    public var username: String

    public init(id: Int, username: String) {
        self.id = id
        self.username = username
    }
}

public struct Me: Codable, Hashable, Sendable {
    public var id: Int
    public var username: String
    public var role: String
    public var theme: String
    public var color: String
    public var normalizeVolume: Bool
    /// Whether imports are private when nobody says otherwise. Missing in what older versions of the app stored.
    public var importPrivate: Bool?
    /// Whether the radios stand among the playlists. Missing in what older versions of the app stored.
    public var showRadios: Bool?
    /// The smart shuffle adds one song after this many of the list. Older servers do not send it.
    public var smartShuffleEvery: Int?
    /// 0 is off. Missing in what older versions of the app stored.
    public var crossfadeS: Int?
}

public struct Login: Codable, Sendable {
    public var token: String
    public var user: Me
}

public struct ArtistRef: Codable, Hashable, Sendable {
    public var id: Int
    public var name: String
}

public struct AlbumRef: Codable, Hashable, Sendable {
    public var id: Int
    public var title: String
}

/// OKLCH hue in degrees and how colorful the cover is, from 0 (gray) to 1.
public struct CoverColor: Codable, Hashable, Sendable {
    public var hue: Double
    public var saturation: Double

    public init(hue: Double, saturation: Double) {
        self.hue = hue
        self.saturation = saturation
    }
}

public struct SourceAudio: Codable, Hashable, Sendable {
    public var codec: String
    public var sampleRate: Int?
    public var bitrateKbps: Int?
    public var channels: Int?
    public var bitDepth: Int?
    public var sizeBytes: Int
    public var lossless: Bool
    public var flac: Bool

    public var format: String {
        var parts = [codec.uppercased()]
        if let bitDepth { parts.append("\(bitDepth) bit") }
        if let sampleRate { parts.append("\(sampleRate) Hz") }
        if !lossless, let bitrateKbps { parts.append("\(bitrateKbps) kbps") }
        return parts.joined(separator: " · ")
    }
}

public struct Track: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var youtubeId: String
    public var sourceAudio: SourceAudio?
    public var streamCodec: String?
    public var streamBitrateKbps: Int?
    public var recordingId: String?
    public var isrc: String?
    public var title: String
    public var artist: ArtistRef
    public var album: AlbumRef?
    public var durationS: Int?
    public var status: String
    /// Read `cover` instead: this one is missing in what a device stored before 2026-12-24 and in older servers.
    public var coverId: String?
    public var hasCover: Bool
    public var coverColor: CoverColor?
    public var gainDb: Double?
    public var liked: Bool
    /// Missing in what older versions of the app stored.
    public var addedAt: String?
    public var uploaded: Bool?
    public var `private`: Bool?
    /// Loaded by the radio; it disappears unless the user keeps it. Older servers know no radio.
    public var temporary: Bool?

    /// Only this user sees and hears it.
    public var isPrivate: Bool { `private` == true }
    public var isReady: Bool { status == "ready" }
    /// The id of the picture it shows (`MediaPath.cover`).
    public var cover: String? { coverId ?? (hasCover ? youtubeId : nil) }
    public var durationMs: Int { (durationS ?? 0) * 1000 }

    public init(
        id: Int, youtubeId: String, title: String, artist: ArtistRef, album: AlbumRef? = nil, durationS: Int? = nil,
        status: String = "ready", coverId: String? = nil, hasCover: Bool = false, coverColor: CoverColor? = nil, gainDb: Double? = nil,
        liked: Bool = false
    ) {
        self.id = id
        self.youtubeId = youtubeId
        self.title = title
        self.artist = artist
        self.album = album
        self.durationS = durationS
        self.status = status
        self.coverId = coverId
        self.hasCover = hasCover
        self.coverColor = coverColor
        self.gainDb = gainDb
        self.liked = liked
    }

    /// Stands in for a track the server no longer knows, so that queue and index still match.
    static func placeholder(_ id: Int) -> Track {
        Track(id: id, youtubeId: "", title: "–", artist: ArtistRef(id: 0, name: "–"), status: "failed")
    }
}

public struct Page<Item: Codable & Sendable>: Codable, Sendable {
    public var items: [Item]
    public var nextCursor: String?
}

public struct Artist: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var name: String
    public var trackCount: Int
}

public struct ArtistDetail: Codable, Hashable, Sendable {
    public var id: Int
    public var name: String
    public var trackCount: Int
    public var albums: [Album]
    public var tracks: [Track]
}

public struct Album: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var title: String
    public var year: Int?
    public var artist: ArtistRef
    public var trackCount: Int
    public var coverYoutubeId: String?
}

public struct AlbumDetail: Codable, Hashable, Sendable {
    public var id: Int
    public var title: String
    public var year: Int?
    public var artist: ArtistRef
    public var coverYoutubeId: String?
    public var tracks: [Track]
    public var durationS: Int
}

public struct Playlist: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var name: String
    public var description: String
    public var visibility: String
    public var owner: UserRef
    public var trackCount: Int
    public var durationS: Int
    public var coverYoutubeIds: [String]
    public var hasCustomCover: Bool
    public var followed: Bool
    public var isOwner: Bool
    public var canAdd: Bool
    public var canReorder: Bool
    public var createdAt: String
    public var updatedAt: String
    /// When this user last heard a song out of it, nil: never, or the server does not say it.
    public var lastPlayedAt: String?
}

public struct PlaylistEntry: Codable, Hashable, Identifiable, Sendable {
    public var track: Track
    public var position = 0
    public var addedAt = ""
    public var canRemove = false

    public var id: Int { track.id }

    init(track: Track, position: Int = 0, addedAt: String = "", canRemove: Bool = false) {
        self.track = track
        self.position = position
        self.addedAt = addedAt
        self.canRemove = canRemove
    }
}

public struct PlaylistDetail: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var name: String
    public var description: String
    public var visibility: String
    public var owner: UserRef
    public var trackCount: Int
    public var durationS: Int
    public var coverYoutubeIds: [String]
    public var hasCustomCover: Bool
    public var followed: Bool
    public var isOwner: Bool
    public var canAdd: Bool
    public var canReorder: Bool
    public var createdAt: String
    public var updatedAt: String
    /// When this user last heard a song out of it, nil: never, or the server does not say it.
    public var lastPlayedAt: String?
    public var entries: [PlaylistEntry]

    public var tracks: [Track] { entries.map(\.track) }
}

public struct AddedTracks: Codable, Sendable {
    public var added: Int
    public var skipped: Int
}

public struct Job: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var title: String
    public var status: String
    public var total: Int
    public var done: Int
    public var failed: Int
    public var skipped: Int
    public var createdAt: String
    public var `private`: Bool?

    public var isPrivate: Bool { `private` == true }
    public var isActive: Bool { status == "queued" || status == "running" }
}

public struct JobItem: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var title: String
    public var status: String
    public var progress: Double
    public var errorCode: String?
    public var trackId: Int?
}

public struct JobDetail: Codable, Hashable, Sendable {
    public var id: Int
    public var title: String
    public var status: String
    public var failed: Int
    public var items: [JobItem]

    /// Tracks that were not in the library before the import.
    public var newTracks: Int { items.count(where: { $0.status == "queued" }) }
}

public struct VideoPreview: Codable, Hashable, Sendable {
    public var youtubeId: String
    public var title: String
    public var artist: String
    public var durationS: Int?
    public var thumbnailUrl: String?
    public var existingTrackId: Int?
}

public struct PlaylistPreview: Codable, Hashable, Sendable {
    public var title: String
    public var channel: String
    public var count: Int
    public var truncated: Bool
}

public struct ImportPreview: Codable, Hashable, Sendable {
    /// `needs_choice`, `video` or `playlist`.
    public var kind: String
    public var video: VideoPreview?
    public var playlist: PlaylistPreview?
}

public struct SpotifyImport: Codable, Hashable, Sendable {
    public var id: Int
    public var name: String
}

public struct LinkMatch: Codable, Hashable, Sendable {
    public var kind: String
}

public struct SearchResult: Codable, Hashable, Sendable {
    public var youtube: LinkMatch?
    public var tracks: [Track]
    public var artists: [Artist]
    public var albums: [Album]
    public var playlists: [Playlist]

    public var isEmpty: Bool { tracks.isEmpty && artists.isEmpty && albums.isEmpty && playlists.isEmpty }
}

public struct YtMusicTrack: Codable, Hashable, Sendable {
    public var youtubeId: String?
    public var title: String
    public var artists: [String]
    public var album: String?
    public var durationS: Int?
    public var thumbnailUrl: String?
    public var existingTrackId: Int?
    /// Of a song that is not on YouTube.
    public var url: String?

    /// What the server imports it from.
    public var link: String? { url ?? youtubeId.map { "https://www.youtube.com/watch?v=\($0)" } }
}

public struct YtMusicRelease: Codable, Hashable, Identifiable, Sendable {
    public var browseId: String
    public var title: String
    public var artists: [String]
    public var kind: String
    public var year: Int?
    public var thumbnailUrl: String?
    /// On the page of an artist: whether the library has `all` or `some` of its songs. Older servers do not say it.
    public var imported: String?

    public var id: String { browseId }
    public var isImported: Bool { imported == "all" }
}

public struct YtMusicAlbum: Codable, Hashable, Sendable {
    public var browseId: String
    public var title: String
    public var artists: [String]
    public var year: Int?
    public var thumbnailUrl: String?
    public var tracks: [YtMusicTrack]
}

public struct YtMusicArtistRef: Codable, Hashable, Identifiable, Sendable {
    public var channelId: String
    public var name: String
    public var thumbnailUrl: String?

    public var id: String { channelId }
}

public struct YtMusicArtist: Codable, Hashable, Sendable {
    public var channelId: String
    public var name: String
    public var releases: [YtMusicRelease]
    public var maxImportReleases: Int
    /// There are more releases than the server lists.
    public var truncated: Bool?

    /// Albums, EPs and singles, as the pages show them; empty ones are left out.
    public var groups: [(kind: String, releases: [YtMusicRelease])] {
        ["album", "ep", "single"].map { kind in (kind, releases.filter { $0.kind == kind }) }.filter { !$0.releases.isEmpty }
    }

    /// What the library does not have completely, albums first.
    public var missing: [String] { groups.flatMap(\.releases).filter { !$0.isImported }.map(\.browseId) }
    public var isComplete: Bool { missing.isEmpty && !releases.isEmpty }

    /// Everything that is missing, as far as one import can take it.
    public var preselected: Set<String> { Set(missing.prefix(maxImportReleases)) }
}

/// The page of the app for a link to an artist or album on YouTube Music.
public enum MusicLink: Equatable, Sendable {
    case artist(String), album(String)

    public init?(_ link: String) {
        guard let url = URLComponents(string: link), url.host?.lowercased() == "music.youtube.com" else { return nil }
        let parts = url.path.split(separator: "/").map(String.init)
        guard parts.count == 2, ["channel", "browse"].contains(parts[0]) else { return nil }
        if parts[1].wholeMatch(of: #/UC[\w-]{22}/#) != nil {
            self = .artist(parts[1])
        } else if parts[0] == "browse", parts[1].wholeMatch(of: #/MPREb_[\w-]+/#) != nil {
            self = .album(parts[1])
        } else {
            return nil
        }
    }
}

public struct YtMusicSearchResult: Codable, Hashable, Sendable {
    public var songs: [YtMusicTrack]
    public var albums: [YtMusicRelease]
    public var artists: [YtMusicArtistRef]

    public var isEmpty: Bool { songs.isEmpty && albums.isEmpty && artists.isEmpty }
}

/// A video of regular YouTube, which has no artists.
public struct YoutubeVideo: Codable, Hashable, Sendable {
    public var youtubeId: String
    public var title: String
    public var channel: String
    public var durationS: Int?
    public var thumbnailUrl: String?
    public var existingTrackId: Int?

    /// It is imported and queued like a song of YouTube Music.
    public var song: YtMusicTrack {
        YtMusicTrack(
            youtubeId: youtubeId, title: title, artists: channel.isEmpty ? [] : [channel], durationS: durationS,
            thumbnailUrl: thumbnailUrl, existingTrackId: existingTrackId)
    }
}

/// A song on SoundCloud, which has no artists either.
public struct SoundcloudTrack: Codable, Hashable, Sendable {
    public var url: String
    public var title: String
    public var channel: String
    public var durationS: Int?
    public var thumbnailUrl: String?
    public var existingTrackId: Int?

    /// It is imported and queued like a song of YouTube Music.
    public var song: YtMusicTrack {
        YtMusicTrack(
            title: title, artists: channel.isEmpty ? [] : [channel], durationS: durationS, thumbnailUrl: thumbnailUrl,
            existingTrackId: existingTrackId, url: url)
    }
}

/// `GET /api/search/sound`: songs of the library that fit a description, the best first.
public struct SoundSearchResult: Codable, Hashable, Sendable {
    /// `ready`, `not_analyzed`, `not_ready` or `off`.
    public var status: String
    public var tracks: [Track]
}

/// `GET /api/tracks/{id}/similar`.
public struct SimilarTracks: Codable, Hashable, Sendable {
    /// Whether the song itself was analyzed.
    public var analyzed: Bool
    public var items: [Track]
}

public struct HistoryEntry: Codable, Hashable, Sendable {
    public var track: Track
    public var playedAt: String
}

/// Something the user heard last, grouped by where it came from. The field with the name of the type is set; liked songs
/// have none.
public struct RecentItem: Codable, Hashable, Identifiable, Sendable {
    public static let liked = "liked"

    public var type: String
    public var playlist: Playlist?
    public var album: Album?
    public var radio: RadioRef?
    public var track: Track?

    public var id: String {
        "\(type)-\(playlist?.id ?? album?.id ?? radio?.id ?? track?.id ?? 0)"
    }
}

/// With the cover of the song that was heard last.
public struct RecentArtist: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var name: String
    public var coverId: String?
}

/// What sounds like a song the user heard.
public struct SimilarRow: Codable, Hashable, Identifiable, Sendable {
    public var seed: Track
    public var tracks: [Track]

    public var id: Int { seed.id }
}

public struct HomeData: Codable, Hashable, Sendable {
    public var recent: [RecentItem] = []
    public var recentArtists: [RecentArtist] = []
    public var recentlyAdded: [Track] = []
    public var playlists: [Playlist] = []
    public var rediscover: [Track] = []
    public var similar: [SimilarRow] = []
    /// Of the library, but not heard for a month.
    public var albums: [Album] = []
    public var unheard: [Track] = []
    /// Good songs to begin a radio with.
    public var radioSongs: [Track] = []

    public var isEmpty: Bool {
        recent.isEmpty && recentlyAdded.isEmpty && playlists.isEmpty && rediscover.isEmpty
    }
}

extension HomeData {
    /// A server from before 2026-12-25 only has some of the rows.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        func row<T: Decodable>(_ key: CodingKeys) throws -> [T] { try values.decodeIfPresent([T].self, forKey: key) ?? [] }
        self.init(
            recent: try row(.recent), recentArtists: try row(.recentArtists), recentlyAdded: try row(.recentlyAdded),
            playlists: try row(.playlists), rediscover: try row(.rediscover), similar: try row(.similar),
            albums: try row(.albums), unheard: try row(.unheard), radioSongs: try row(.radioSongs))
    }
}

// MARK: - Radio

/// `GET /api/radios`: the radios among the playlists, the last one started first.
public struct RadioRef: Codable, Hashable, Identifiable, Sendable {
    public static let path = "/api/radios"

    public var seedTrackId: Int
    public var seed: Track

    public var id: Int { seedTrackId }
}

public struct Radio: Codable, Hashable, Sendable {
    /// Starts one.
    public static let start = "/api/radio"

    public static let moods = ["same", "sadder", "happier", "calmer", "harder"]

    public static func path(_ seedTrackId: Int) -> String { "\(RadioRef.path)/\(seedTrackId)" }

    /// The track it began with; also the id of the player context.
    public var seedTrackId: Int
    public var title: String
    public var artist: String
    /// The suggestions are still being looked for.
    public var starting: Bool
    /// So are the ones the user asked for with "More songs".
    public var extending: Bool?
    /// So are other songs, after the user chose a mood or skipped several.
    public var renewing: Bool?
    /// One of `moods`: what it sounds like compared with its song.
    public var mood: String?
    /// The song was analyzed, so that a mood can be chosen. Nil: the server knows no moods yet.
    public var hasMoods: Bool?
    /// So many songs, the first one included, are not in the library. Nil: the server cannot keep or extend a whole
    /// radio yet.
    public var unkept: Int?
    /// `youtube_blocked`, `youtube_unavailable`, `no_match` or `no_songs`.
    public var notice: String?
    /// The user does not want to see it among the playlists.
    public var hidden: Bool?
    /// Always the first song, not one of the entries; nil when it was deleted.
    public var seed: Track?
    /// In the order they play, then those that wait.
    public var entries: [RadioEntry]

    public var ownPath: String { Self.path(seedTrackId) }

    /// All songs of its page. The first one can come from another radio, and can be kept as well then.
    public var songs: [RadioEntry] {
        guard let seed else { return entries }
        let first = RadioEntry(
            youtubeId: seed.youtubeId, title: seed.title, artists: [seed.artist.name], state: "ready",
            new: seed.temporary == true, track: seed)
        return [first] + entries.filter { $0.youtubeId != seed.youtubeId }
    }

    /// The queue that plays `track`, and its place in there. Only what the server already handed over: songs of the
    /// library that still wait would fill the queue, and nothing new would be loaded.
    public func startAt(_ track: Track) -> (tracks: [Track], index: Int) {
        let tracks = playable(also: track)
        return (tracks, tracks.firstIndex { $0.id == track.id } ?? 0)
    }

    /// Goes on after what was heard already, or begins with the song of the radio.
    public func goOn() -> (tracks: [Track], index: Int) {
        let begun = entries.contains { $0.result != nil }
        let left = entries.filter { $0.track != nil && $0.result == nil }
        if begun, let next = (left.first { $0.state == "ready" } ?? left.first)?.track { return startAt(next) }
        // All of them were heard: only the first song, so that new ones follow it.
        return (begun ? Array(playable().prefix(1)) : playable(), 0)
    }

    private func playable(also: Track? = nil) -> [Track] {
        [seed].compactMap { $0 }
            + entries.compactMap { entry in
                entry.state == "ready" || entry.track?.id == also?.id ? entry.track : nil
            }
    }
}

public struct RadioEntry: Codable, Hashable, Identifiable, Sendable {
    public var youtubeId: String
    public var title: String
    public var artists: [String]
    public var thumbnailUrl: String?
    /// `waiting`, `loading` or `ready`.
    public var state: String
    /// Not in the library when it was suggested.
    public var new: Bool
    /// `heard` or `skipped`.
    public var result: String?
    /// As soon as the song can be played.
    public var track: Track?

    public var id: String { youtubeId }
}

// MARK: - Player

public enum RepeatMode: String, Codable, CaseIterable, Sendable {
    case off, all, one
}

public struct PlayerContext: Codable, Hashable, Sendable {
    /// The type of the context of a radio; its id is the one of the track it began with.
    public static let radio = "radio"

    public var type: String?
    public var id: Int?

    public init(type: String? = nil, id: Int? = nil) {
        self.type = type
        self.id = id
    }

    /// The server wants both fields, also when they are empty.
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(type, forKey: .type)
        try container.encode(id, forKey: .id)
    }
}

public struct Target: Codable, Hashable, Sendable {
    /// `client` or `output`.
    public var kind: String
    public var id: String
    public var deviceId: String?
    public var name: String
    public var type: String
    public var volume: Double?
}

public struct Device: Codable, Hashable, Identifiable, Sendable {
    public var kind: String
    public var id: String
    public var deviceId: String?
    public var name: String
    public var type: String
    public var volume: Double?
    public var online: Bool
    public var active: Bool
    public var isGroup: Bool
    /// Whether it can be a speaker of a party; older servers do not say.
    public var party: Bool?
}

public struct PlayerSession: Codable, Hashable, Sendable {
    /// New at every start of the server.
    public var epoch: String
    /// Which of two states of one epoch is newer.
    public var seq: Int
    public var revision: Int
    public var queueRevision: Int
    public var index: Int
    public var trackId: Int?
    public var context: PlayerContext
    public var shuffle: Bool
    /// Only together with `shuffle`; older servers do not send it.
    public var smartShuffle: Bool?
    public var `repeat`: RepeatMode
    public var isPlaying: Bool
    public var positionMs: Int
    public var positionRevision: Int
    public var durationMs: Int?
    public var active: Target?
    /// The device that was asked to take over the music and has not answered yet.
    public var pending: Target?
    public var notice: String?
    public var noticeName: String?
}

public struct PlayerQueue: Codable, Hashable, Sendable {
    public var queueRevision: Int
    public var queue: [Int]
    public var originalQueue: [Int]?
    /// Positions of what the user queued; older servers do not send it.
    public var queued: [Int]?
}

/// First event of every stream: the complete current state.
public struct SyncEvent: Codable, Sendable {
    public var epoch: String
    public var streamId: String
    public var player: PlayerSession
    public var devices: [Device]
    public var versions: [String: Int]
    /// Older servers know no parties.
    public var party: PartyView?
}

/// Answer to `POST /api/events/alive`.
public struct AliveAnswer: Codable, Sendable {
    public var epoch: String
    public var seq: Int
    public var versions: [String: Int]
    public var partySeq: Int?
}

public struct ChangedEvent: Codable, Sendable {
    public var topic: String
    public var by: String?
    public var trackId: Int?
    public var liked: Bool?
}
