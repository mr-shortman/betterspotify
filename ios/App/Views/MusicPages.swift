/// Albums and artists of YouTube Music before they are imported.
import HomejamCore
import SwiftUI

/// Next to every import button: whether only the user gets the songs. All of these switches are the same one.
struct PrivateSwitch: View {
    /// Says below it what it means, where there is room.
    var hint = false
    @Environment(Account.self) private var account

    var body: some View {
        let on = account.importsPrivate
        VStack(alignment: .leading, spacing: 8) {
            Button { account.importsPrivate = !on } label: {
                Label("Private", systemImage: on ? "lock.fill" : "lock.open")
            }
            .buttonStyle(QuietButtonStyle(active: on))
            .accessibilityAddTraits(on ? [.isToggle, .isSelected] : .isToggle)
            .accessibilityHint("Only you see and hear private songs.")
            .accessibilityIdentifier("import-private")
            if hint && on { Text("Only you see and hear private songs.").style(.second).opacity(0.85) }
        }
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
                        Task { requested = await account.importAlbum(id) }
                    }
                    .buttonStyle(MainButtonStyle())
                    .disabled(requested || album.tracks.allSatisfy { $0.existingTrackId != nil || $0.youtubeId == nil })
                    PrivateSwitch(hint: true)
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

/// Everything an artist has released, preselected: a tap on a cover looks into it, the box takes it along.
struct MusicArtistView: View {
    let id: String
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    /// nil: the user changed nothing yet.
    @State private var chosen: Set<String>?
    @State private var busy = false
    /// What the last import took, so that it is not started twice.
    @State private var imported: Set<String>?

    var body: some View {
        Loaded(path: "/api/ytmusic/artists/\(escaped(id))", topics: ["library"]) { (artist: YtMusicArtist) in
            let selected = chosen?.intersection(artist.missing) ?? artist.preselected
            List {
                head(artist, selected).plainRow()
                ForEach(artist.groups, id: \.kind) { group in
                    Text(groupName(group.kind)).style(.section).padding(.top, 14).plainRow().accessibilityAddTraits(.isHeader)
                    ForEach(group.releases) { release in row(release, selected).plainRow() }
                }
            }
            .listStyle(.plain)
        }
        .buttonStyle(.plain)
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }

    private func head(_ artist: YtMusicArtist, _ selected: Set<String>) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: "YouTube Music").style(.second).opacity(0.85)
                Text(artist.name).style(.page).lineLimit(3).accessibilityAddTraits(.isHeader)
                Text("\(artist.releases.count) releases").style(.second).opacity(0.85)
            }
            if artist.isComplete {
                Label("Everything from this artist is in the library", systemImage: "checkmark.circle.fill").style(.title)
                    .accessibilityIdentifier("artist-complete")
            } else {
                importButtons(artist, selected)
            }
            if artist.truncated == true {
                Text("Only the first \(artist.releases.count) releases are shown.").style(.second).opacity(0.85)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.hero, in: .rect(cornerRadius: 24))
    }

    private func importButtons(_ artist: YtMusicArtist, _ selected: Set<String>) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Button {
                busy = true
                Task {
                    if await account.importArtist(id, releases: selected) { imported = selected }
                    busy = false
                }
            } label: {
                HStack(spacing: 8) {
                    if busy { ProgressView().tint(palette(.onAccent)) } else { Image(systemName: "arrow.down") }
                    Text("Import selection (\(selected.count))")
                }
            }
            .buttonStyle(MainButtonStyle())
            .disabled(busy || selected.isEmpty || selected.count > artist.maxImportReleases || selected == imported)
            .accessibilityIdentifier("import-artist")
            HStack(spacing: 10) {
                PrivateSwitch()
                Button(selected.isEmpty ? "Select all" : "Select none") {
                    chosen = selected.isEmpty ? artist.preselected : []
                }
                .buttonStyle(QuietButtonStyle())
                .accessibilityIdentifier("select-releases")
            }
            Group {
                if busy {
                    Text("The tracks are being collected. This can take a minute or two.")
                } else {
                    if account.importsPrivate { Text("Only you see and hear private songs.") }
                    Text("Songs of a single that are already on a selected album or EP are skipped.")
                }
                if artist.missing.count > artist.maxImportReleases {
                    Text("At most \(artist.maxImportReleases) releases can be imported at once.")
                }
            }
            .style(.second)
            .opacity(0.85)
        }
    }

    private func row(_ release: YtMusicRelease, _ selected: Set<String>) -> some View {
        let on = selected.contains(release.browseId)
        return HStack(spacing: 4) {
            RouteButton(route: .musicAlbum(release.browseId)) {
                ResultRow(title: release.title, second: details(release)) { ForeignCover(url: release.thumbnailUrl) }
            }
            if release.isImported {
                Image(systemName: "checkmark").foregroundStyle(palette(.accent)).frame(width: 44, height: 44)
                    .accessibilityHidden(true)
            } else {
                Button {
                    chosen = on ? selected.subtracting([release.browseId]) : selected.union([release.browseId])
                } label: {
                    Image(systemName: on ? "checkmark.circle.fill" : "circle").imageScale(.large)
                        .foregroundStyle(palette(on ? .accent : .muted))
                        .frame(width: 44, height: 44).contentShape(.rect)
                }
                .accessibilityLabel("Select \(release.title)")
                .accessibilityAddTraits(on ? [.isToggle, .isSelected] : .isToggle)
                .accessibilityIdentifier("select-\(release.title)")
            }
        }
    }

    private func details(_ release: YtMusicRelease) -> String {
        let state: String? =
            switch release.imported {
            case "all": String(localized: "In the library")
            case "some": String(localized: "Partly in the library")
            default: nil
            }
        return [release.year.map(String.init), state].compactMap { $0 }.joined(separator: " · ")
    }

    private func groupName(_ kind: String) -> LocalizedStringKey {
        switch kind {
        case "album": "Albums"
        case "ep": "EPs"
        default: "Singles"
        }
    }
}
