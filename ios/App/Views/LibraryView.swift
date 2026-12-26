import HomejamCore
import SwiftUI

struct LibraryView: View {
    @Environment(\.palette) private var palette
    @Environment(Account.self) private var account
    @RememberedSort("playlists", [.updated, .played, .created, .name]) private var sort: SortChoice
    @State private var creates = false
    /// Playlists of others that can be followed.
    @State private var others: [Playlist] = []
    @State private var radios: [RadioRef] = []

    private struct RadioKey: Hashable { var changes: Int, shown: Bool }

    /// They need the server, so there are none without a connection.
    private var showsRadios: Bool { account.showsRadios && account.connectivity.online }

    var body: some View {
        Loaded(path: "/api/playlists?scope=library", topics: ["playlists", "library", "history"]) { (lists: [Playlist]) in
            List {
                HStack(spacing: 8) {
                    link("Tracks", .tracks)
                    link("Albums", .albums)
                    link("Artists", .artists)
                }
                .plainRow()
                row(.liked) {
                    HStack(spacing: 12) {
                        Image(systemName: "heart.fill")
                            .foregroundStyle(palette(.text))
                            .frame(width: 56, height: 56)
                            .background(palette.hero, in: .rect(cornerRadius: 12))
                        Text("Liked songs").style(.title)
                    }
                }
                if showsRadios {
                    ForEach(radios) { radio in
                        RouteButton(route: .radio(radio.id)) { RadioRow(radio: radio) }
                        .buttonStyle(SwipedRowButtonStyle())
                        .plainRow()
                        .accessibilityIdentifier("listed-radio-\(radio.seed.title)")
                        .swipeActions(edge: .trailing) {
                            Button("Hide from playlists", systemImage: "eye.slash") {
                                radios.removeAll { $0.id == radio.id }
                                account.hideRadio(radio.id, true)
                            }
                            .labelStyle(.iconOnly)
                            .tint(palette.swipeSecond)
                        }
                    }
                }
                HStack {
                    Text("Playlists").style(.section).accessibilityAddTraits(.isHeader)
                    Spacer()
                    SortMenu(sort: $sort, keys: _sort.keys).foregroundStyle(palette(.muted))
                }
                .padding(.top, 8)
                .plainRow()
                ForEach(sort.sorted(lists)) { list in row(.playlist(list.id)) { PlaylistRow(list: list) } }
                if !others.isEmpty {
                    Text("From others").style(.section).padding(.top, 14).plainRow().accessibilityAddTraits(.isHeader)
                    ForEach(sort.sorted(others)) { list in row(.playlist(list.id)) { PlaylistRow(list: list) } }
                }
            }
            .listStyle(.plain)
        }
        .page()
        .navigationTitle("Library")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("New playlist", systemImage: "plus") { creates = true }
            }
            MainToolbar()
        }
        .sheet(isPresented: $creates) { PlaylistForm() }
        .task(id: account.live.count(["playlists", "history"])) {
            if let lists: [Playlist] = await account.fetch("/api/playlists?scope=discover") { others = lists }
        }
        .task(id: RadioKey(changes: account.live.count(["radio", "library"]), shown: showsRadios)) {
            guard showsRadios, let list: [RadioRef] = await account.fetch(RadioRef.path) else { return }
            radios = list
        }
    }

    private func link(_ title: LocalizedStringKey, _ route: Route) -> some View {
        ZStack {
            // A link in a list row would make the whole row tappable and show an arrow.
            RouteButton(route: route) { Text(title).lineLimit(1).frame(maxWidth: .infinity) }
                .buttonStyle(QuietButtonStyle())
        }
    }

    private func row(_ route: Route, @ViewBuilder label: () -> some View) -> some View {
        RouteButton(route: route) { label().frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect) }
            .buttonStyle(.plain)
            .plainRow()
    }
}

/// Opens a page from inside a list, without the arrow of `NavigationLink`.
struct RouteButton<Label: View>: View {
    let route: Route
    @ViewBuilder let label: Label
    @Environment(Navigator.self) private var navigator

    var body: some View {
        Button { navigator.open(route) } label: { label }
    }
}

struct PlaylistRow: View {
    let list: Playlist
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            PlaylistCover(list).frame(width: 56, height: 56)
            VStack(alignment: .leading, spacing: 2) {
                Text(list.name).style(.title)
                Group {
                    if list.isOwner {
                        Text("\(list.trackCount) tracks")
                    } else {
                        Text(verbatim: list.owner.username)
                    }
                }
                .style(.second)
                .foregroundStyle(palette(.muted))
            }
            .lineLimit(1)
            Spacer(minLength: 0)
        }
        .contentShape(.rect)
    }
}

struct LikedView: View {
    @Environment(Account.self) private var account
    @RememberedSort("liked", [.added, .title, .artist]) private var sort: SortChoice

    var body: some View {
        Loaded(path: "/api/likes", topics: ["likes", "library"]) { (loaded: [Track]) in
            let tracks = sort.sorted(liked: loaded.filter(account.isLiked))
            TrackList(tracks: tracks, context: PlayerContext(type: "liked")) {
                VStack(alignment: .leading, spacing: 8) {
                    ListHead(title: String(localized: "Liked songs"), tracks: tracks) {
                        Image(systemName: "heart.fill").font(.system(size: 56))
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    } actions: {
                        PlayButtons(tracks: tracks, context: PlayerContext(type: "liked"))
                        DownloadButton(
                            source: OfflineSource(
                                id: OfflineSource.liked, name: String(localized: "Liked songs"), tracks: tracks))
                    }
                    if tracks.count > 1 { SortMenu(sort: $sort, keys: _sort.keys, addedTitle: "Date liked") }
                }
            }
        }
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Head of a page with tracks: cover, name, buttons, on the color of the music.
struct ListHead<Picture: View, Actions: View>: View {
    let title: String
    var second: LocalizedStringKey?
    var note = ""
    /// nil: how many there are says nothing.
    let tracks: [Track]?
    @ViewBuilder let picture: Picture
    @ViewBuilder let actions: Actions
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .bottom, spacing: 16) {
                picture.frame(width: 124, height: 124).background(palette(.raised), in: .rect(cornerRadius: 16))
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.custom("Instrument Sans", size: 24, relativeTo: .title).weight(.semibold))
                        .tracking(-0.5).lineLimit(3).minimumScaleFactor(0.8).accessibilityAddTraits(.isHeader)
                    if let second { Text(second).style(.second).opacity(0.85) }
                    if let tracks {
                        Text("\(tracks.count) tracks").style(.second).opacity(0.85)
                        Text(verbatim: longDuration(seconds: tracks.reduce(0) { $0 + ($1.durationS ?? 0) })).style(.second).opacity(0.85)
                    }
                }
            }
            if !note.isEmpty { Text(note).style(.second).opacity(0.85) }
            HStack(spacing: 10) { actions }.disabled(tracks?.isEmpty == true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.hero, in: .rect(cornerRadius: 24))
    }
}

struct TrackList<Head: View>: View {
    let tracks: [Track]
    let context: PlayerContext
    var numbered = false
    @ViewBuilder let head: Head
    @Environment(Account.self) private var account

    var body: some View {
        List {
            head.buttonStyle(.plain).plainRow()
            ForEach(Array(tracks.enumerated()), id: \.element.id) { index, track in
                TrackRow(track: track, number: index + 1, showsCover: !numbered) {
                    account.sync.playContext(tracks, at: index, context: context)
                }
                .plainRow()
            }
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 10)
    }
}

struct AlbumView: View {
    let id: Int

    var body: some View {
        Loaded(path: "/api/albums/\(id)", topics: ["library", "likes"]) { (album: AlbumDetail) in
            let context = PlayerContext(type: "album", id: id)
            TrackList(tracks: album.tracks, context: context, numbered: true) {
                ListHead(
                    title: album.title, second: "\(album.artist.name)\(album.year.map { " · \(String($0))" } ?? "")",
                    tracks: album.tracks
                ) {
                    Cover(coverId: album.coverYoutubeId, large: true, radius: 16)
                } actions: {
                    PlayButtons(tracks: album.tracks, context: context)
                    DownloadButton(source: OfflineSource(album))
                    RouteButton(route: .artist(album.artist.id)) { Image(systemName: "person") }
                        .buttonStyle(QuietButtonStyle())
                        .accessibilityLabel("Go to artist")
                }
            }
        }
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Songs of the library that sound like one song.
struct SimilarView: View {
    let id: Int
    @Environment(Account.self) private var account
    @State private var track: Track?

    var body: some View {
        Loaded(path: "/api/tracks/\(id)/similar", topics: ["library", "likes"]) { (similar: SimilarTracks) in
            let context = PlayerContext(type: "tracks")
            TrackList(tracks: similar.items, context: context) {
                VStack(alignment: .leading, spacing: 20) {
                    ListHead(title: track?.title ?? "", second: "Sounds similar", tracks: similar.items) {
                        if let track { Cover(track, large: true, radius: 16) }
                    } actions: {
                        PlayButtons(tracks: similar.items, context: context)
                    }
                    if similar.items.isEmpty {
                        Text(similar.analyzed
                            ? "No other song has been analyzed yet." : "This song has not been analyzed yet. Try again later.")
                            .style(.second)
                    }
                }
            }
        }
        .page()
        .navigationBarTitleDisplayMode(.inline)
        .task(id: id) { track = await account.fetch("/api/tracks/\(id)") }
    }
}

struct ArtistView: View {
    let id: Int
    @Environment(Account.self) private var account

    var body: some View {
        Loaded(path: "/api/artists/\(id)", topics: ["library", "likes"]) { (artist: ArtistDetail) in
            let context = PlayerContext(type: "artist", id: id)
            TrackList(tracks: artist.tracks, context: context) {
                VStack(alignment: .leading, spacing: 20) {
                    ListHead(title: artist.name, tracks: artist.tracks) {
                        Cover(coverId: artist.tracks.lazy.compactMap(\.cover).first, large: true, radius: 62)
                    } actions: {
                        PlayButtons(tracks: artist.tracks, context: context)
                    }
                    if !artist.albums.isEmpty {
                        Text("Albums").style(.section)
                        ScrollView(.horizontal) {
                            HStack(alignment: .top, spacing: 14) {
                                ForEach(artist.albums) { album in
                                    RouteButton(route: .album(album.id)) {
                                        Tile(title: album.title, second: album.year.map(String.init)) {
                                            Cover(coverId: album.coverYoutubeId, large: true, radius: 16)
                                        }
                                    }
                                }
                            }
                        }
                        .scrollIndicators(.hidden)
                        .scrollClipDisabled()
                    }
                    Text("Tracks").style(.section)
                }
            }
        }
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct ArtistsView: View {
    var body: some View {
        Loaded(path: "/api/artists?sort=name", topics: ["library"]) { (artists: [Artist]) in
            List(artists) { artist in
                RouteButton(route: .artist(artist.id)) { ArtistRow(artist: artist) }.buttonStyle(.plain).plainRow()
            }
            .listStyle(.plain)
        }
        .page()
        .navigationTitle("Artists")
    }
}

struct ArtistRow: View {
    let artist: Artist
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "person.fill").foregroundStyle(palette(.muted))
                .frame(width: 48, height: 48).background(palette(.raised), in: .circle)
            VStack(alignment: .leading, spacing: 2) {
                Text(artist.name).style(.title)
                Text("\(artist.trackCount) tracks").style(.second).foregroundStyle(palette(.muted))
            }
            .lineLimit(1)
            Spacer(minLength: 0)
        }
        .contentShape(.rect)
    }
}

struct AlbumsView: View {
    var body: some View {
        Loaded(path: "/api/albums?sort=title", topics: ["library"]) { (albums: [Album]) in
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 16)], spacing: 20) {
                    ForEach(albums) { album in
                        RouteButton(route: .album(album.id)) {
                            Tile(title: album.title, second: album.artist.name, width: nil) {
                                Cover(coverId: album.coverYoutubeId, large: true, radius: 16)
                            }
                        }
                    }
                }
                .padding(16)
            }
        }
        .buttonStyle(.plain)
        .page()
        .navigationTitle("Albums")
    }
}

/// All tracks of the server, page by page.
struct AllTracksView: View {
    @Environment(Account.self) private var account
    @State private var tracks: [Track] = []
    @State private var cursor: String?
    @State private var complete = false
    @State private var error: Error?
    @State private var sort = "added_at"

    private struct Key: Hashable { var changes: Int, sort: String, online: Bool }

    var body: some View {
        List {
            ForEach(Array(tracks.enumerated()), id: \.element.id) { index, track in
                TrackRow(track: track) {
                    account.sync.playContext(tracks, at: index, context: PlayerContext(type: "tracks"))
                }
                .plainRow()
            }
            if let error {
                Text(errorText(error)).style(.second).plainRow()
            } else if !complete {
                ProgressView().frame(maxWidth: .infinity).plainRow().task(id: tracks.count) { await more() }
            }
        }
        .listStyle(.plain)
        .page()
        .navigationTitle("Tracks")
        .toolbar {
            Menu("Sort", systemImage: "arrow.up.arrow.down") {
                Picker("Sort", selection: $sort) {
                    Text("Recently added").tag("added_at")
                    Text("Title").tag("title")
                    Text("Artist").tag("artist")
                }
            }
        }
        .task(id: Key(changes: account.live.count(["library"]), sort: sort, online: account.connectivity.online)) { await reload() }
    }

    private func page(_ cursor: String?, limit: Int) async throws -> Page<Track> {
        let next = cursor.map { "&cursor=\(escaped($0))" } ?? ""
        let path = "/api/tracks?sort=\(sort)&limit=\(limit)\(next)"
        return try await account.load(path)
    }

    /// As many as were shown before, so that the list does not jump.
    private func reload() async {
        do {
            let page = try await page(nil, limit: min(200, max(50, tracks.count)))
            (tracks, cursor, complete, error) = (page.items, page.nextCursor, page.nextCursor == nil, nil)
        } catch is CancellationError {
        } catch { if tracks.isEmpty { self.error = error } }
    }

    private func more() async {
        guard let cursor else { return }
        guard let page = try? await page(cursor, limit: 100), cursor == self.cursor else { return }
        let known = Set(tracks.map(\.id))
        tracks += page.items.filter { !known.contains($0.id) }
        (self.cursor, complete) = (page.nextCursor, page.nextCursor == nil)
    }
}
