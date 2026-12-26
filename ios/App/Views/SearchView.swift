import HomejamCore
import SwiftUI

/// One field for the library, YouTube, SoundCloud and links; and a second way that searches by the sound.
struct SearchView: View {
    @Environment(Account.self) private var account
    @State private var text = ""
    @State private var query = ""
    @State private var library: SearchResult?
    @State private var bySound = false

    private struct Key: Hashable { var query: String, changes: Int, online: Bool, bySound: Bool }

    private var isLink: Bool { query.hasPrefix("http://") || query.hasPrefix("https://") }

    var body: some View {
        List {
            if isLink {
                LinkImport(url: query)
            } else {
                Picker("Search", selection: $bySound) {
                    Text("By name").tag(false)
                    Text("By sound").tag(true)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("search-by")
                .plainRow()
                if bySound {
                    SoundResults(query: query) { text = $0 }
                } else if query.isEmpty {
                    ContentUnavailableView(
                        "Search", systemImage: "magnifyingglass",
                        description: Text("Find music in the library, on YouTube and SoundCloud, or paste a link."))
                    .plainRow()
                } else {
                    if let library, !library.isEmpty { LibraryResults(result: library) }
                    if account.connectivity.online {
                        OnlineResults(query: query)
                    } else {
                        Text("YouTube and SoundCloud can only be searched with a connection.").style(.second).plainRow()
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.immediately)
        .buttonStyle(.plain)
        .page()
        .navigationTitle("Search")
        .toolbar { MainToolbar() }
        .searchable(text: $text, prompt: bySound ? Text("Describe what you want to hear") : Text("Songs, artists or a link"))
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .task(id: text) {
            // Not after every letter.
            try? await Task.sleep(for: .milliseconds(text.isEmpty ? 0 : 350))
            if !Task.isCancelled { query = text.trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        .task(id: Key(query: query, changes: account.live.count(["library"]), online: account.connectivity.online, bySound: bySound)) {
            guard !query.isEmpty, !isLink, !bySound else { return library = nil }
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
                    Cover(coverId: album.coverYoutubeId)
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

/// Songs of the library that fit a description, the best first. Nothing of it leaves the server.
private struct SoundResults: View {
    let query: String
    let choose: (String) -> Void
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var result: SoundSearchResult?
    @State private var error: String?
    @State private var busy = false
    /// Scrolling back to the first row starts its task again.
    @State private var loadedFor: String?

    private struct Key: Hashable { var query: String, online: Bool }

    /// Shorter texts describe nothing.
    private var isReady: Bool { query.count >= 3 && account.connectivity.online }

    private static var examples: [String] {
        [
            String(localized: "Driving alone at night in the rain"), String(localized: "Angry street rap with a hard bass"),
            String(localized: "Calm acoustic guitar at a campfire"), String(localized: "Fast techno for a party"),
        ]
    }

    var body: some View {
        // This row is always there, because it holds the task.
        VStack(alignment: .leading, spacing: 8) {
            if !account.connectivity.online {
                Text("The search by sound needs a connection.")
            } else if !isReady {
                Text("Describe what you want to hear: a mood, a place, instruments, a genre. The songs of your library that fit best come first.")
            } else if let error {
                Text(error)
            } else if let note {
                Text(note)
            } else if busy && result == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .style(.second)
        .foregroundStyle(palette(.muted))
        .plainRow()
        .task(id: Key(query: query, online: account.connectivity.online)) { await load() }
        if account.connectivity.online && !isReady {
            Text("For example").style(.section).padding(.top, 14).plainRow().accessibilityAddTraits(.isHeader)
            ForEach(Self.examples, id: \.self) { example in
                Button { choose(example) } label: {
                    Label(example, systemImage: "waveform").frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(.rect)
                }
                .plainRow()
            }
        }
        if isReady, error == nil, let tracks = result?.tracks {
            ForEach(Array(tracks.enumerated()), id: \.element.id) { index, track in
                TrackRow(track: track) {
                    account.sync.playContext(tracks, at: index, context: PlayerContext(type: "search"))
                }
                .plainRow()
            }
        }
    }

    private var note: LocalizedStringKey? {
        guard let result else { return nil }
        switch result.status {
        case "not_analyzed":
            return "No song has been analyzed yet. An admin can add an analyzer in the web app that listens to the songs."
        case "not_ready":
            return "The songs are being analyzed. The search by sound starts as soon as the analyzer has brought the part that understands texts."
        case "off": return "The search by sound is switched off on this server."
        default: return result.tracks.isEmpty ? "Nothing found." : nil
        }
    }

    private func load() async {
        guard isReady, loadedFor != query else { return }
        busy = true
        error = nil
        do {
            // Every search computes on the server, so it starts when the sentence is probably finished.
            try await Task.sleep(for: .milliseconds(400))
            result = try await account.load("/api/search/sound?limit=50&q=\(escaped(String(query.prefix(300))))")
            loadedFor = query
            busy = false
        } catch is CancellationError {
        } catch {
            self.error = errorText(error)
            busy = false
        }
    }
}

/// What is not in the library yet. The device remembers whether the user prefers regular YouTube or SoundCloud, which have
/// songs that YouTube Music does not know.
private struct OnlineResults: View {
    let query: String
    @AppStorage("searchSource") private var source = "ytmusic"

    private var title: LocalizedStringKey {
        switch source {
        case "youtube": return "On YouTube"
        case "soundcloud": return "On SoundCloud"
        default: return "On YouTube Music"
        }
    }

    var body: some View {
        HStack {
            Text(title).style(.section).accessibilityAddTraits(.isHeader)
            Spacer()
            PrivateSwitch()
        }
        .padding(.top, 14)
        .plainRow()
        Picker("Search on", selection: $source) {
            Text(verbatim: "YouTube Music").tag("ytmusic")
            Text(verbatim: "YouTube").tag("youtube")
            Text(verbatim: "SoundCloud").tag("soundcloud")
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("search-source")
        .plainRow()
        switch source {
        case "youtube", "soundcloud": SongResults(query: query, onSoundcloud: source == "soundcloud").id(source)
        default: MusicResults(query: query)
        }
    }
}

/// Videos of regular YouTube or songs of SoundCloud.
private struct SongResults: View {
    let query: String
    let onSoundcloud: Bool
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var songs: [YtMusicTrack]?
    @State private var error: String?
    /// Scrolling back to the first row starts its task again.
    @State private var loadedFor: String?

    var body: some View {
        // This row is always there, because it holds the task.
        Group {
            if let error {
                Text(error).style(.second).foregroundStyle(palette(.muted))
            } else if songs == nil || loadedFor != query {
                ProgressView().frame(maxWidth: .infinity)
            } else if songs?.isEmpty == true {
                Text("Nothing found.").style(.second).foregroundStyle(palette(.muted))
            } else if onSoundcloud {
                Text("A tap on a song opens it on SoundCloud. Many official songs are missing, because SoundCloud only plays them in its own app.")
                    .style(.second).foregroundStyle(palette(.muted))
            } else {
                Text("A tap on a video opens it on YouTube.").style(.second).foregroundStyle(palette(.muted))
            }
        }
        .plainRow()
        .task(id: query) { await load() }
        if let songs, error == nil {
            ForEach(songs, id: \.link) { song in
                MusicTrackRow(song: song, page: song.link.flatMap { URL(string: $0) }).plainRow()
            }
        }
    }

    private func load() async {
        guard loadedFor != query else { return }
        error = nil
        do {
            // This one leaves the server, so it waits a little longer for the user to finish.
            try await Task.sleep(for: .milliseconds(300))
            let words = escaped(String(query.prefix(200)))
            if onSoundcloud {
                let found: [SoundcloudTrack] = try await account.api.get("/api/soundcloud/search?q=\(words)")
                songs = found.map(\.song)
            } else {
                let found: [YoutubeVideo] = try await account.api.get("/api/youtube/search?q=\(words)")
                songs = found.map(\.song)
            }
            loadedFor = query
        } catch is CancellationError {
        } catch { self.error = errorText(error) }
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
            // In a list the task belongs to a single row, which is therefore always there: on the group every row would
            // start its own.
            Group {
                if let error {
                    Text(error).style(.second).foregroundStyle(palette(.muted))
                } else if busy {
                    ProgressView().frame(maxWidth: .infinity)
                } else if result?.isEmpty == true {
                    Text("Nothing found.").style(.second).foregroundStyle(palette(.muted))
                } else {
                    Color.clear.frame(height: 1).accessibilityHidden(true)
                }
            }
            .plainRow()
            .task(id: query) { await load() }
            if let result, error == nil {
                if !result.artists.isEmpty { MusicArtists(artists: result.artists).plainRow() }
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
            }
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

/// The artists of a search in one line; each of them can be imported as a whole.
private struct MusicArtists: View {
    let artists: [YtMusicArtistRef]
    @Environment(\.palette) private var palette

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(artists) { artist in
                    RouteButton(route: .musicArtist(artist.channelId)) {
                        HStack(spacing: 8) {
                            ForeignCover(url: artist.thumbnailUrl, radius: 17).frame(width: 34, height: 34)
                            Text(artist.name).style(.title).lineLimit(1)
                        }
                        .padding(.leading, 6)
                        .padding(.trailing, 16)
                        .frame(minHeight: 46)
                        .background(palette(.raised), in: .capsule)
                        .contentShape(.capsule)
                    }
                    .accessibilityIdentifier("music-artist-\(artist.name)")
                }
            }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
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

/// A song of YouTube Music or SoundCloud, or a video, with a button that imports it. Swiped like any other song it joins the queue, which
/// imports it as well.
struct MusicTrackRow: View {
    let song: YtMusicTrack
    /// Where to look at it first.
    var page: URL?
    @Environment(\.openURL) private var openURL
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var requested = false

    private var isKnown: Bool { song.existingTrackId != nil || requested }

    var body: some View {
        HStack(spacing: 12) {
            let row = ResultRow(title: song.title, second: song.artists.joined(separator: ", ")) { ForeignCover(url: song.thumbnailUrl) }
            if let page { Button { openURL(page) } label: { row }.accessibilityHint(Text(song.url == nil ? "Opens YouTube" : "Opens SoundCloud")) } else { row }
            if let seconds = song.durationS {
                Text(verbatim: duration(ms: seconds * 1000)).style(.second).monospacedDigit().foregroundStyle(palette(.muted))
            }
            if isKnown {
                Image(systemName: "checkmark").foregroundStyle(palette(.accent)).frame(width: 44, height: 44)
                    .accessibilityLabel("In the library")
            } else if song.link != nil {
                Button(action: importSong) {
                    Image(systemName: "plus.circle").imageScale(.large).frame(width: 44, height: 44).contentShape(.rect)
                }
                .accessibilityLabel("Import")
                .accessibilityIdentifier("import-\(song.title)")
            }
        }
        .buttonStyle(SwipedRowButtonStyle())
        .opacity(song.link == nil ? 0.45 : 1)
        .queueSwipe(isKnown || song.link != nil ? queue : nil) {
            if !isKnown && song.link != nil {
                Button("Import", systemImage: "plus.circle", action: importSong).tint(palette.swipeSecond)
            }
        }
    }

    private func importSong() {
        guard let link = song.link else { return }
        requested = true
        account.importLink(link) { requested = false }
    }

    private func queue() {
        let before = requested
        requested = true
        account.addToQueue(song) { requested = before }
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
    private var music: MusicLink? { MusicLink(url) }

    var body: some View {
        // One row, whatever it shows: another row would start the task again.
        VStack(alignment: .leading, spacing: 0) {
            if let music {
                VStack(alignment: .leading, spacing: 14) {
                    Text("An album or artist on YouTube Music").style(.title)
                    RouteButton(route: route(music)) { Text("Open") }.buttonStyle(MainButtonStyle())
                }
            } else if isSpotify {
                offer("Spotify playlist", "The matches are reviewed in the web app.") { importSpotify() }
            } else if let error {
                Text(error).style(.title).foregroundStyle(palette(.danger))
            } else if let video = preview?.video {
                VStack(alignment: .leading, spacing: 14) {
                    ResultRow(title: video.title, second: video.artist) { ForeignCover(url: video.thumbnailUrl) }
                    if video.existingTrackId != nil {
                        Label("In the library", systemImage: "checkmark").style(.second)
                    } else {
                        PrivateSwitch(hint: true)
                        button { account.importLink(url, undo: again) }
                    }
                }
            } else if let list = preview?.playlist {
                VStack(alignment: .leading, spacing: 14) {
                    ResultRow(title: list.title, second: list.channel) { ForeignCover() }
                    Text("\(list.count) tracks").style(.second)
                    PrivateSwitch(hint: true)
                    button { account.importLink(url, playlist: true, undo: again) }
                }
            } else if preview?.kind == "needs_choice" {
                VStack(alignment: .leading, spacing: 12) {
                    Text("The link belongs to a video in a playlist. What should be imported?").style(.title)
                    PrivateSwitch(hint: true)
                    HStack {
                        Button("Only the video") { importNow { account.importLink(url, undo: again) } }
                        Button("The playlist") { importNow { account.importLink(url, playlist: true, undo: again) } }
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
            guard !isSpotify, music == nil else { return }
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

    /// The server refused it, so the buttons work again.
    private func again() { done = false }

    private func route(_ link: MusicLink) -> Route {
        switch link {
        case .artist(let id): .musicArtist(id)
        case .album(let id): .musicAlbum(id)
        }
    }

    private func importSpotify() {
        struct Body: Encodable { var url: String }
        account.attempt(success: "Searching for the songs. Go on in the web app.") {
            let _: SpotifyImport = try await account.api.post("/api/spotify-imports", Body(url: url))
        } undo: { done = false }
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
                            HStack(spacing: 6) {
                                Text(job.title).style(.title).lineLimit(1)
                                if job.isPrivate { PrivateMark().foregroundStyle(palette(.muted)) }
                            }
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
                    .queueSwipe(queue(item)) { EmptyView() }
                    .plainRow()
                }
            }
            .listStyle(.plain)
        }
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }

    private func queue(_ item: JobItem) -> (() -> Void)? {
        guard let id = item.trackId, !["failed", "skipped"].contains(item.status) else { return nil }
        return { Task { await account.addToQueue(trackId: id) } }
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
