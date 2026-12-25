/// What the pages show without a connection: answers to GET requests of `/api`, made from the downloads of this device
/// (port of `frontend/src/offline/answers.ts`). Lists only contain what is on the device.
import Foundation

public struct OfflineLibrary {
    private let sources: [OfflineSource]
    /// Everything that can be played, each track once.
    let tracks: [Track]

    public init(plan: OfflinePlan, stored: Set<String>) {
        sources = plan.sources
        tracks = plan.wanted.filter { stored.contains($0.youtubeId) }
    }

    var playlists: [Playlist] { sources.compactMap(\.playlist) }

    /// Downloaded albums as the server described them, others from the tracks that are here.
    var albums: [AlbumDetail] {
        var albums = sources.compactMap(\.albumDetail)
        let known = Set(albums.map(\.id))
        for tracks in grouped(tracks, by: { $0.album?.id }) {
            guard let first = tracks.first, let album = first.album, !known.contains(album.id) else { continue }
            albums.append(
                AlbumDetail(
                    id: album.id, title: album.title, year: nil, artist: first.artist,
                    coverYoutubeId: tracks.lazy.compactMap(\.cover).first, tracks: tracks,
                    durationS: tracks.reduce(0) { $0 + ($1.durationS ?? 0) }))
        }
        return albums.sorted { before($0.title, $1.title) }
    }

    var artists: [Artist] {
        grouped(tracks, by: { $0.artist.id })
            .map { Artist(id: $0[0].artist.id, name: $0[0].artist.name, trackCount: $0.count) }
            .sorted { before($0.name, $1.name) }
    }

    func artist(_ id: Int) -> ArtistDetail? {
        let own = tracks.filter { $0.artist.id == id }
        let albums = albums.filter { $0.artist.id == id }
        guard let name = own.first?.artist.name ?? albums.first?.artist.name else { return nil }
        return ArtistDetail(id: id, name: name, trackCount: own.count, albums: albums.map(\.album), tracks: own)
    }

    func page(_ query: [String: String]) -> Page<Track>? {
        if query["ids"] != nil || query["q"] != nil { return nil }
        var sorted = tracks
        switch query["sort"] ?? "added_at" {
        case "title": sorted.sort { before($0.title, $1.title) }
        case "artist": sorted.sort { before($0.artist.name, $1.artist.name) }
        // Lists of an older version of the app do not have the date.
        default: sorted.sort { ($0.addedAt ?? "", $0.id) > ($1.addedAt ?? "", $1.id) }
        }
        let start = min(max(0, query["cursor"].flatMap(Int.init) ?? 0), sorted.count)
        let end = min(start + max(1, query["limit"].flatMap(Int.init) ?? 50), sorted.count)
        return Page(items: Array(sorted[start..<end]), nextCursor: end < sorted.count ? String(end) : nil)
    }

    func search(_ text: String) -> SearchResult {
        let words = folded(text).split(separator: " ")
        func matches(_ fields: String?...) -> Bool {
            let fields = fields.map { folded($0 ?? "") }
            return !words.isEmpty && words.allSatisfy { word in fields.contains { $0.contains(word) } }
        }
        return SearchResult(
            youtube: nil,
            tracks: Array(tracks.filter { matches($0.title, $0.artist.name, $0.album?.title) }.prefix(20)),
            artists: artists.filter { matches($0.name) },
            albums: albums.map(\.album).filter { matches($0.title) },
            playlists: playlists.filter { matches($0.name) })
    }

    /// The rows of the last visit, as far as they are here.
    func home(_ last: HomeData?) -> HomeData {
        let here = Set(tracks.map(\.id))
        let lists = Set(playlists.map(\.id))
        let albums = Set(albums.map(\.id))
        let artists = Set(tracks.map(\.artist.id))
        let hasLiked = sources.contains { $0.id == OfflineSource.liked }
        func only(_ tracks: [Track]?) -> [Track] { (tracks ?? []).filter { here.contains($0.id) } }
        // A radio needs the server.
        func opens(_ item: RecentItem) -> Bool {
            if let list = item.playlist { return lists.contains(list.id) }
            if let album = item.album { return albums.contains(album.id) }
            if let track = item.track { return here.contains(track.id) }
            return item.type == RecentItem.liked && hasLiked
        }
        let similar = (last?.similar ?? []).map { SimilarRow(seed: $0.seed, tracks: only($0.tracks)) }
        return HomeData(
            recent: (last?.recent ?? []).filter(opens),
            recentArtists: (last?.recentArtists ?? []).filter { artists.contains($0.id) },
            recentlyAdded: page(["limit": "20"])?.items ?? [], playlists: playlists, rediscover: only(last?.rediscover),
            similar: similar.filter { !$0.tracks.isEmpty },
            albums: (last?.albums ?? []).filter { albums.contains($0.id) }, unheard: only(last?.unheard))
    }

    /// The answer to `path`; `last` is what the server said last. Playlists and liked songs stay as they were, with
    /// everything that is not here grayed out. Nil when this device cannot answer.
    public func answer(_ path: String, last: Data?) -> Data? {
        guard let parts = URLComponents(string: path) else { return last }
        let query = Dictionary(
            (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
        let names = parts.path.split(separator: "/").map(String.init)
        guard names.count >= 2, names[0] == "api" else { return last }
        let id = names.count == 3 ? Int(names[2]) : nil
        switch (names[1], names.count) {
        case ("home", 2): return encoded(home(last.flatMap { try? Json.decode(HomeData.self, from: $0) }))
        case ("tracks", 2): return encoded(page(query))
        case ("albums", 2): return encoded(albums.map(\.album))
        case ("albums", 3): return encoded(sources.first { $0.id == id.map(OfflineSource.album) }?.albumDetail) ?? last
            ?? encoded(albums.first { $0.id == id })
        case ("artists", 2): return encoded(artists)
        case ("artists", 3): return encoded(id.flatMap(artist))
        case ("search", 2): return encoded(search(query["q"] ?? ""))
        case ("likes", 2): return last ?? encoded(sources.first { $0.id == OfflineSource.liked }?.tracks)
        case ("playlists", 2): return last ?? (query["scope"] == "library" ? encoded(playlists) : nil)
        case ("playlists", 3): return last ?? encoded(sources.first { $0.id == id.map(OfflineSource.playlist) }?.playlistDetail)
        default: return last
        }
    }

    private func encoded(_ value: (some Encodable)?) -> Data? { value.flatMap { try? Json.encode($0) } }

    private func grouped(_ tracks: [Track], by key: (Track) -> Int?) -> [[Track]] {
        var places: [Int: Int] = [:]
        var groups: [[Track]] = []
        for track in tracks {
            guard let key = key(track) else { continue }
            if let place = places[key] {
                groups[place].append(track)
            } else {
                places[key] = groups.count
                groups.append([track])
            }
        }
        return groups
    }

    private func folded(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).lowercased()
    }

    private func before(_ a: String, _ b: String) -> Bool { a.localizedCaseInsensitiveCompare(b) == .orderedAscending }
}

extension AlbumDetail {
    var album: Album {
        Album(id: id, title: title, year: year, artist: artist, trackCount: tracks.count, coverYoutubeId: coverYoutubeId)
    }
}
