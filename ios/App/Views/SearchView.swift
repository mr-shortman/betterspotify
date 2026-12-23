import BetterspotifyCore
import SwiftUI

/// One field for the library, YouTube Music and links.
struct SearchView: View {
    @Environment(Account.self) private var account
    @State private var text = ""
    @State private var query = ""
    @State private var library: SearchResult?

    private struct Key: Hashable { var query: String, changes: Int, online: Bool }

    private var isLink: Bool { query.hasPrefix("http://") || query.hasPrefix("https://") }

    var body: some View {
        Group {
            if query.isEmpty {
                ContentUnavailableView(
                    "Search", systemImage: "magnifyingglass",
                    description: Text("Find music in the library and on YouTube Music, or paste a link."))
            } else {
                List {
                    if isLink {
                        LinkImport(url: query)
                    } else {
                        if let library, !library.isEmpty { LibraryResults(result: library) }
                        if account.connectivity.online {
                            MusicResults(query: query)
                        } else {
                            Text("YouTube Music can only be searched with a connection.").style(.second).plainRow()
                        }
                    }
                }
                .listStyle(.plain)
                .scrollDismissesKeyboard(.immediately)
            }
        }
        .buttonStyle(.plain)
        .page()
        .navigationTitle("Search")
        .toolbar { MainToolbar() }
        .searchable(text: $text, prompt: "Songs, artists or a link")
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .task(id: text) {
            // Not after every letter.
            try? await Task.sleep(for: .milliseconds(text.isEmpty ? 0 : 350))
            if !Task.isCancelled { query = text.trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        .task(id: Key(query: query, changes: account.live.count(["library"]), online: account.connectivity.online)) {
            guard !query.isEmpty, !isLink else { return library = nil }
            if let found: SearchResult = await account.fetch("/api/search?q=\(escaped(query))&limit=8") {
                library = found
            }
        }
    }
}

private struct ResultHead: View {
    let title: LocalizedStringKey

    var body: some View {
        Text(title).style(.section).padding(.top, 14).plainRow().accessibilityAddTraits(.isHeader)
    }
}

private struct LibraryResults: View {
    let result: SearchResult
    @Environment(Account.self) private var account

    var body: some View {
        ResultHead(title: "In the library")
        ForEach(result.artists.prefix(3)) { artist in
            RouteButton(route: .artist(artist.id)) { ArtistRow(artist: artist) }.plainRow()
        }
        ForEach(result.albums.prefix(3)) { album in
            RouteButton(route: .album(album.id)) {
                ResultRow(title: album.title, second: "\(kindName("album")) · \(album.artist.name)") {
                    Cover(youtubeId: album.coverYoutubeId)
                }
            }
            .plainRow()
        }
        ForEach(result.playlists.prefix(3)) { list in
            RouteButton(route: .playlist(list.id)) { PlaylistRow(list: list) }.plainRow()
        }
        ForEach(Array(result.tracks.enumerated()), id: \.element.id) { index, track in
            TrackRow(track: track) {
                account.sync.playContext(result.tracks, at: index, context: PlayerContext(type: "search"))
            }
            .plainRow()
        }
    }
}

private struct MusicResults: View {
    let query: String
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var result: YtMusicSearchResult?
    @State private var error: String?
    @State private var busy = true
    /// Scrolling back to the first row starts its task again.
    @State private var loadedFor: String?

    var body: some View {
        Group {
            // In a list the task belongs to a single row: on the group every row would start its own.
            ResultHead(title: "On YouTube Music").task(id: query) { await load() }
            if let error { Text(error).style(.second).foregroundStyle(palette(.muted)).plainRow() }
            if let result, error == nil {
                if result.isEmpty { Text("Nothing found.").style(.second).foregroundStyle(palette(.muted)).plainRow() }
                ForEach(Array(result.songs.prefix(8).enumerated()), id: \.offset) { _, song in
                    MusicTrackRow(song: song).plainRow()
                }
                ForEach(result.albums.prefix(6)) { album in
                    RouteButton(route: .musicAlbum(album.browseId)) {
                        ResultRow(
                            title: album.title,
                            second: ([kindName(album.kind)] + album.artists).joined(separator: " · ")
                        ) {
                            ForeignCover(url: album.thumbnailUrl)
                        }
                    }
                    .plainRow()
                }
                ForEach(result.artists.prefix(3)) { artist in
                    RouteButton(route: .musicArtist(artist.channelId)) {
                        ResultRow(title: artist.name, second: nil) { ForeignCover(url: artist.thumbnailUrl, radius: 24) }
                    }
                    .plainRow()
                }
            }
            if busy { ProgressView().frame(maxWidth: .infinity).plainRow() }
        }
    }

    private func load() async {
        guard loadedFor != query else { return }
        busy = true
        error = nil
        do {
            // This one asks YouTube, so it waits a little longer for the user to finish.
            try await Task.sleep(for: .milliseconds(300))
            result = try await account.api.get("/api/ytmusic/search?q=\(escaped(String(query.prefix(200))))")
            loadedFor = query
            busy = false
        } catch is CancellationError {
        } catch {
            self.error = errorText(error)
            busy = false
        }
    }
}

/// Songs and albums often have the same name.
func kindName(_ kind: String) -> String {
    switch kind {
    case "single": String(localized: "Single")
    case "ep": "EP"
    default: String(localized: "Album")
    }
}

struct ResultRow<Picture: View>: View {
    let title: String
    let second: String?
    @ViewBuilder let picture: Picture
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            picture.frame(width: 48, height: 48)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).style(.title)
                if let second { Text(second).style(.second).foregroundStyle(palette(.muted)) }
            }
            .lineLimit(1)
            Spacer(minLength: 0)
        }
        .contentShape(.rect)
    }
}

/// A song of YouTube Music with a button that imports it.
struct MusicTrackRow: View {
    let song: YtMusicTrack
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var requested = false

    var body: some View {
        HStack(spacing: 12) {
            ResultRow(title: song.title, second: song.artists.joined(separator: ", ")) { ForeignCover(url: song.thumbnailUrl) }
            if let seconds = song.durationS {
                Text(verbatim: duration(ms: seconds * 1000)).style(.second).monospacedDigit().foregroundStyle(palette(.muted))
            }
            if song.existingTrackId != nil || requested {
                Image(systemName: "checkmark").foregroundStyle(palette(.accent)).frame(width: 44, height: 44)
                    .accessibilityLabel("In the library")
            } else if let id = song.youtubeId {
                Button {
                    requested = true
                    account.importLink("https://www.youtube.com/watch?v=\(id)")
                } label: {
                    Image(systemName: "plus.circle").imageScale(.large).frame(width: 44, height: 44).contentShape(.rect)
                }
                .accessibilityLabel("Import")
                .accessibilityIdentifier("import-\(song.title)")
            }
        }
        .opacity(song.youtubeId == nil ? 0.45 : 1)
    }
}

/// What a pasted link leads to.
private struct LinkImport: View {
    let url: String
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var preview: ImportPreview?
    @State private var error: String?
    @State private var done = false

    private var isSpotify: Bool { url.contains("open.spotify.com") }

    var body: some View {
        // One row, whatever it shows: another row would start the task again.
        VStack(alignment: .leading, spacing: 0) {
            if isSpotify {
                offer("Spotify playlist", "The matches are reviewed in the web app.") { importSpotify() }
            } else if let error {
                Text(error).style(.title).foregroundStyle(palette(.danger))
            } else if let video = preview?.video {
                VStack(alignment: .leading, spacing: 14) {
                    ResultRow(title: video.title, second: video.artist) { ForeignCover(url: video.thumbnailUrl) }
                    if video.existingTrackId != nil {
                        Label("In the library", systemImage: "checkmark").style(.second)
                    } else {
                        button { account.importLink(url) }
                    }
                }
            } else if let list = preview?.playlist {
                VStack(alignment: .leading, spacing: 14) {
                    ResultRow(title: list.title, second: list.channel) { ForeignCover() }
                    Text("\(list.count) tracks").style(.second)
                    button { account.importLink(url, playlist: true) }
                }
            } else if preview?.kind == "needs_choice" {
                VStack(alignment: .leading, spacing: 12) {
                    Text("The link belongs to a video in a playlist. What should be imported?").style(.title)
                    HStack {
                        Button("Only the video") { importNow { account.importLink(url) } }
                        Button("The playlist") { importNow { account.importLink(url, playlist: true) } }
                    }
                    .buttonStyle(QuietButtonStyle())
                    .disabled(done)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .plainRow()
        .task(id: url) {
            guard !isSpotify else { return }
            struct Body: Encodable { var url: String }
            (preview, error, done) = (nil, nil, false)
            do {
                preview = try await account.api.post("/api/import/preview", Body(url: url))
            } catch is CancellationError {
            } catch { self.error = errorText(error) }
        }
    }

    private func offer(_ title: LocalizedStringKey, _ note: LocalizedStringKey, _ run: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).style(.section)
            Text(note).style(.second).foregroundStyle(palette(.muted))
            button(run)
        }
    }

    private func button(_ run: @escaping () -> Void) -> some View {
        Button("Import") { importNow(run) }.buttonStyle(MainButtonStyle()).disabled(done)
    }

    private func importNow(_ run: () -> Void) {
        done = true
        run()
    }

    private func importSpotify() {
        struct Body: Encodable { var url: String }
        account.attempt(success: "Searching for the songs. Go on in the web app.") {
            let _: SpotifyImport = try await account.api.post("/api/spotify-imports", Body(url: url))
        } undo: { done = false }
    }
}

struct MusicAlbumView: View {
    let id: String
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var requested = false

    var body: some View {
        Loaded(path: "/api/ytmusic/albums/\(escaped(id))", topics: ["library"]) { (album: YtMusicAlbum) in
            List {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(alignment: .bottom, spacing: 16) {
                        ForeignCover(url: album.thumbnailUrl, radius: 16).frame(width: 124, height: 124)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(album.title).style(.section).lineLimit(3)
                            Text(album.artists.joined(separator: ", ")).style(.second)
                            if let year = album.year { Text(verbatim: String(year)).style(.second) }
                        }
                    }
                    Button("Import album") {
                        requested = true
                        account.attempt(success: "Added to the downloads") {
                            let _: JobDetail = try await account.api.post(
                                "/api/ytmusic/albums/\(escaped(id))/import", [String: String]())
                        } undo: { requested = false }
                    }
                    .buttonStyle(MainButtonStyle())
                    .disabled(requested || album.tracks.allSatisfy { $0.existingTrackId != nil || $0.youtubeId == nil })
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.hero, in: .rect(cornerRadius: 24))
                .plainRow()
                ForEach(Array(album.tracks.enumerated()), id: \.offset) { _, song in MusicTrackRow(song: song).plainRow() }
            }
            .listStyle(.plain)
        }
        .buttonStyle(.plain)
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct MusicArtistView: View {
    let id: String

    var body: some View {
        Loaded(path: "/api/ytmusic/artists/\(escaped(id))", topics: ["library"]) { (artist: YtMusicArtist) in
            List {
                Text(artist.name).style(.page).plainRow()
                ForEach(artist.releases) { release in
                    RouteButton(route: .musicAlbum(release.browseId)) {
                        ResultRow(
                            title: release.title,
                            second: ([kindName(release.kind)] + (release.year.map { [String($0)] } ?? [])).joined(separator: " · ")
                        ) {
                            ForeignCover(url: release.thumbnailUrl)
                        }
                    }
                    .plainRow()
                }
            }
            .listStyle(.plain)
        }
        .buttonStyle(.plain)
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Imports

struct ImportsView: View {
    @Environment(\.palette) private var palette

    var body: some View {
        Loaded(path: "/api/import/jobs", topics: ["jobs"]) { (jobs: [Job]) in
            List {
                if jobs.isEmpty {
                    ContentUnavailableView(
                        "No imports yet", systemImage: "arrow.down.circle",
                        description: Text("Search for a song and import it."))
                    .plainRow()
                }
                ForEach(jobs) { job in
                    RouteButton(route: .importDetail(job.id)) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(job.title).style(.title).lineLimit(1)
                            if job.isActive {
                                ProgressView(value: Double(job.done + job.failed + job.skipped), total: Double(max(1, job.total)))
                            }
                            Group {
                                if job.failed > 0 {
                                    Text("\(job.failed) failed").foregroundStyle(palette(.danger))
                                } else {
                                    Text("\(job.done) of \(job.total) done").foregroundStyle(palette(.muted))
                                }
                            }
                            .style(.second)
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(palette(.surface), in: .rect(cornerRadius: 16))
                        .contentShape(.rect)
                    }
                    .plainRow()
                }
            }
            .listStyle(.plain)
        }
        .buttonStyle(.plain)
        .page()
        .navigationTitle("Imports")
    }
}

struct ImportView: View {
    let id: Int
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette

    var body: some View {
        Loaded(path: "/api/import/jobs/\(id)", topics: ["jobs"]) { (job: JobDetail) in
            List {
                Text(job.title).style(.section).plainRow()
                if job.failed > 0 {
                    Button("Try failed tracks again") {
                        account.attempt {
                            let _: JobDetail = try await account.api.post(
                                "/api/import/jobs/\(id)/retry", [String: String]())
                        }
                    }
                    .buttonStyle(QuietButtonStyle())
                    .plainRow()
                }
                ForEach(job.items) { item in
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title).style(.title).lineLimit(1)
                            if let code = item.errorCode {
                                Text(errorText(APIError(status: 422, code: code))).style(.second)
                                    .foregroundStyle(palette(.danger))
                            }
                        }
                        Spacer(minLength: 0)
                        state(item)
                    }
                    .frame(minHeight: 44)
                    .plainRow()
                }
            }
            .listStyle(.plain)
        }
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder private func state(_ item: JobItem) -> some View {
        switch item.status {
        case "done", "reused": Image(systemName: "checkmark").foregroundStyle(palette(.accent)).accessibilityLabel("Done")
        case "failed": Image(systemName: "exclamationmark.triangle").foregroundStyle(palette(.danger)).accessibilityLabel("Failed")
        case "skipped": Image(systemName: "minus").foregroundStyle(palette(.muted)).accessibilityLabel("Skipped")
        case "downloading", "processing":
            ProgressView(value: min(1, max(0, item.progress > 1 ? item.progress / 100 : item.progress)))
                .progressViewStyle(RingStyle()).frame(width: 20, height: 20)
        default: Image(systemName: "clock").foregroundStyle(palette(.muted)).accessibilityLabel("Waiting")
        }
    }
}
