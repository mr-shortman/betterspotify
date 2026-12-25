import HomejamCore
import SwiftUI

/// What was heard last, what is new, and suggestions.
struct HomeView: View {
    @Environment(Account.self) private var account
    @Environment(Navigator.self) private var navigator
    @Environment(\.palette) private var palette

    private static let unheardRows = 8

    var body: some View {
        Loaded(path: "/api/home", topics: ["library", "playlists", "history"]) { (home: HomeData) in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    if home.isEmpty {
                        ContentUnavailableView(
                            "Nothing here yet", systemImage: "music.note.list",
                            description: Text("Search for a song and import it."))
                    }
                    if !home.recentArtists.isEmpty { artists(home.recentArtists) }
                    if !home.recent.isEmpty {
                        section("Recently played") {
                            ForEach(home.recent) { recent($0) }
                        }
                    }
                    if !home.playlists.isEmpty {
                        section("Playlists") {
                            ForEach(home.playlists) { playlist($0) }
                        }
                    }
                    shelf("Recently added", home.recentlyAdded)
                    forYou(home)
                }
                .padding(.vertical, 8)
            }
        }
        .buttonStyle(.plain)
        .page()
        .navigationTitle("Home")
        .toolbar { MainToolbar() }
    }

    // MARK: Heard last

    private func artists(_ artists: [RecentArtist]) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(artists) { artist in
                    NavigationLink(value: Route.artist(artist.id)) {
                        HStack(spacing: 8) {
                            Cover(coverId: artist.coverId, radius: 16).frame(width: 32, height: 32)
                            Text(verbatim: artist.name).style(.second).fontWeight(.medium).lineLimit(1)
                        }
                        .padding(.leading, 6)
                        .padding(.trailing, 16)
                        .frame(height: 44)
                        .background(palette(.raised), in: .capsule)
                    }
                }
            }
            .padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Recently heard artists")
    }

    @ViewBuilder private func recent(_ item: RecentItem) -> some View {
        if let list = item.playlist {
            playlist(list)
        } else if let album = item.album {
            self.album(album)
        } else if let radio = item.radio {
            NavigationLink(value: Route.radio(radio.id)) { RadioTile(seed: radio.seed) }
        } else if let track = item.track {
            song(track, at: 0, of: [track])
        } else if item.type == RecentItem.liked {
            NavigationLink(value: Route.liked) {
                Tile(title: String(localized: "Liked songs")) {
                    RoundedRectangle(cornerRadius: 16).fill(palette.hero)
                        .aspectRatio(1, contentMode: .fit)
                        .overlay { Image(systemName: "heart.fill").font(.system(size: 44)) }
                }
            }
        }
    }

    // MARK: Suggestions

    @ViewBuilder private func forYou(_ home: HomeData) -> some View {
        let radioSongs = home.radioSongs.filter(account.canStartRadio)
        if !(home.similar.isEmpty && home.albums.isEmpty && home.unheard.isEmpty && radioSongs.isEmpty && home.rediscover.isEmpty) {
            VStack(alignment: .leading, spacing: 2) {
                Text("For you").style(.page).accessibilityAddTraits(.isHeader)
                Text("From your library, new every day").style(.second).foregroundStyle(palette(.muted))
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            if let first = home.similar.first { similar(first) }
            if !home.albums.isEmpty {
                section("Albums for today") {
                    ForEach(home.albums) { album($0) }
                }
            }
            if !home.unheard.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Not heard yet").style(.section).accessibilityAddTraits(.isHeader)
                    ForEach(Array(home.unheard.prefix(Self.unheardRows).enumerated()), id: \.element.id) { index, track in
                        TrackRow(track: track) { play(home.unheard, at: index) }
                    }
                }
                .padding(.horizontal, 16)
            }
            ForEach(home.similar.dropFirst()) { similar($0) }
            if !radioSongs.isEmpty {
                section("Start a radio") {
                    ForEach(radioSongs) { track in
                        Button {
                            account.startRadio(track)
                            navigator.open(.radio(track.id))
                        } label: {
                            RadioTile(seed: track)
                        }
                    }
                }
            }
            shelf("Haven't heard in a while", home.rediscover)
        }
    }

    private func similar(_ row: SimilarRow) -> some View {
        shelf("Because you heard “\(row.seed.title)”", row.tracks)
    }

    // MARK: Tiles

    private func playlist(_ list: Playlist) -> some View {
        NavigationLink(value: Route.playlist(list.id)) {
            Tile(title: list.name, second: list.owner.username) { PlaylistCover(list, large: true, radius: 16) }
        }
    }

    private func album(_ album: Album) -> some View {
        NavigationLink(value: Route.album(album.id)) {
            Tile(title: album.title, second: album.artist.name) { Cover(coverId: album.coverYoutubeId, large: true, radius: 16) }
        }
    }

    private func song(_ track: Track, at index: Int, of tracks: [Track]) -> some View {
        Button { play(tracks, at: index) } label: {
            Tile(title: track.title, second: track.artist.name, isPrivate: track.isPrivate) { Cover(track, large: true, radius: 16) }
        }
        .disabled(!track.isReady)
    }

    private func play(_ tracks: [Track], at index: Int) {
        account.sync.playContext(tracks, at: index, context: PlayerContext(type: "tracks"))
    }

    @ViewBuilder private func shelf(_ title: LocalizedStringKey, _ tracks: [Track]) -> some View {
        if !tracks.isEmpty {
            section(title) {
                ForEach(Array(tracks.enumerated()), id: \.element.id) { index, track in song(track, at: index, of: tracks) }
            }
        }
    }

    private func section(_ title: LocalizedStringKey, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).style(.section).lineLimit(1).padding(.horizontal, 16).accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: 14, content: content).padding(.horizontal, 16)
            }
            .scrollIndicators(.hidden)
        }
    }
}

/// The song a radio begins with; the mark tells it from the song itself.
private struct RadioTile: View {
    let seed: Track
    @Environment(\.palette) private var palette

    var body: some View {
        Tile(title: seed.title, second: "Radio · \(seed.artist.name)") {
            Cover(seed, large: true, radius: 16)
                .overlay(alignment: .topLeading) {
                    Image(systemName: radioSymbol).font(.system(size: 14, weight: .bold))
                        .foregroundStyle(palette(.onAccent))
                        .frame(width: 34, height: 34)
                        .background(palette(.accent), in: .circle)
                        .padding(8)
                        .accessibilityHidden(true)
                }
        }
    }
}

/// Cover with two lines below it.
struct Tile<Picture: View>: View {
    let title: String
    var second: String?
    var isPrivate = false
    var width: CGFloat? = 144
    @ViewBuilder let picture: Picture
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            picture.frame(width: width, height: width).padding(.bottom, 6)
            Text(title).style(.title)
            if let second {
                HStack(spacing: 4) {
                    if isPrivate { PrivateMark() }
                    Text(second)
                }
                .style(.second)
                .foregroundStyle(palette(.muted))
            }
        }
        .lineLimit(1)
        .frame(width: width, alignment: .leading)
        .contentShape(.rect)
    }
}
