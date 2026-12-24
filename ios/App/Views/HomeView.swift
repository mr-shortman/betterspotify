import HomejamCore
import SwiftUI

struct HomeView: View {
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette

    var body: some View {
        Loaded(path: "/api/home", topics: ["library", "playlists", "history"]) { (home: HomeData) in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    if home.isEmpty {
                        ContentUnavailableView(
                            "Nothing here yet", systemImage: "music.note.list",
                            description: Text("Search for a song and import it."))
                    }
                    shelf("Recently played", home.recentlyPlayed)
                    if !home.playlists.isEmpty {
                        section("Playlists") {
                            ForEach(home.playlists) { list in
                                NavigationLink(value: Route.playlist(list.id)) {
                                    Tile(title: list.name, second: list.owner.username) { PlaylistCover(list, large: true, radius: 16) }
                                }
                            }
                        }
                    }
                    shelf("Recently added", home.recentlyAdded)
                    shelf("Haven't heard in a while", home.rediscover)
                }
                .padding(.vertical, 8)
            }
        }
        .buttonStyle(.plain)
        .page()
        .navigationTitle("Home")
        .toolbar { MainToolbar() }
    }

    @ViewBuilder private func shelf(_ title: LocalizedStringKey, _ tracks: [Track]) -> some View {
        if !tracks.isEmpty {
            section(title) {
                ForEach(Array(tracks.enumerated()), id: \.offset) { index, track in
                    Button {
                        account.sync.playContext(tracks, at: index, context: PlayerContext(type: "tracks"))
                    } label: {
                        Tile(title: track.title, second: track.artist.name, isPrivate: track.isPrivate) { Cover(track, large: true, radius: 16) }
                    }
                    .disabled(!track.isReady)
                }
            }
        }
    }

    private func section(_ title: LocalizedStringKey, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).style(.section).padding(.horizontal, 16).accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: 14, content: content).padding(.horizontal, 16)
            }
            .scrollIndicators(.hidden)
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
