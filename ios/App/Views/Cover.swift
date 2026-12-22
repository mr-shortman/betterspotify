import BetterspotifyCore
import SwiftUI

/// The cover of a track or album.
struct Cover: View {
    var youtubeId: String?
    var large = false
    var radius: CGFloat = 12

    var body: some View {
        ServerImage(path: youtubeId.map { MediaPath.cover($0, large: large) }, youtubeId: youtubeId, large: large)
            .clipShape(.rect(cornerRadius: radius))
    }
}

extension Cover {
    init(_ track: Track, large: Bool = false, radius: CGFloat = 12) {
        self.init(youtubeId: track.hasCover ? track.youtubeId : nil, large: large, radius: radius)
    }
}

/// Own cover, or the first four of its tracks.
struct PlaylistCover: View {
    let id: Int
    let hasCustomCover: Bool
    let updatedAt: String
    let covers: [String]
    var large = false
    var radius: CGFloat = 12

    init(_ list: Playlist, large: Bool = false, radius: CGFloat = 12) {
        (id, hasCustomCover, updatedAt, covers) = (list.id, list.hasCustomCover, list.updatedAt, list.coverYoutubeIds)
        (self.large, self.radius) = (large, radius)
    }

    init(_ list: PlaylistDetail, radius: CGFloat = 12) {
        (id, hasCustomCover, updatedAt, covers) = (list.id, list.hasCustomCover, list.updatedAt, list.coverYoutubeIds)
        (large, self.radius) = (true, radius)
    }

    var body: some View {
        Group {
            if hasCustomCover {
                ServerImage(path: "/api/playlists/\(id)/cover?v=\(escaped(updatedAt))")
            } else if covers.count >= 4 {
                Grid(horizontalSpacing: 0, verticalSpacing: 0) {
                    GridRow { small(0); small(1) }
                    GridRow { small(2); small(3) }
                }
                .aspectRatio(1, contentMode: .fit)
            } else {
                Cover(youtubeId: covers.first, large: large, radius: 0)
            }
        }
        .clipShape(.rect(cornerRadius: radius))
    }

    private func small(_ index: Int) -> some View {
        Cover(youtubeId: covers[index], large: large, radius: 0)
    }
}

/// A square picture from the server; a note while there is none.
struct ServerImage: View {
    var path: String?
    var youtubeId: String?
    var large = false
    var symbol = "music.note"
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var loaded: (path: String, image: UIImage)?

    private var image: UIImage? {
        guard let path else { return nil }
        return loaded?.path == path ? loaded?.image : account.images.ready(path)
    }

    var body: some View {
        palette(.raised)
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else {
                    Image(systemName: symbol).foregroundStyle(palette(.muted)).imageScale(large ? .large : .medium)
                }
            }
            .clipped()
            .accessibilityHidden(true)
            .task(id: path) {
                guard let path, image == nil else { return }
                let result =
                    if let youtubeId { await account.images.cover(youtubeId, large: large) } else {
                        await account.images.image(path)
                    }
                if let result, !Task.isCancelled { loaded = (path, result) }
            }
    }
}

/// A picture of YouTube Music. It comes from another server, so it gets no login.
struct ForeignCover: View {
    var url: String?
    var radius: CGFloat = 12
    @Environment(\.palette) private var palette

    var body: some View {
        palette(.raised)
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                AsyncImage(url: url.flatMap(URL.init)) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    Image(systemName: "music.note").foregroundStyle(palette(.muted))
                }
            }
            .clipShape(.rect(cornerRadius: radius))
            .accessibilityHidden(true)
    }
}
