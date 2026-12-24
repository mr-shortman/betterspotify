import HomejamCore
import SwiftUI

/// The radio: the song it began with, what plays, what is still loading, and what the user wants to keep.
struct RadioView: View {
    @Environment(Account.self) private var account

    var body: some View {
        Group {
            if account.startsRadio {
                // Until the new one is there the server only knows the one before.
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Loaded(path: Radio.path, topics: ["radio", "library", "likes"]) { (radio: Radio?) in
                    if let radio {
                        RadioList(radio: radio)
                    } else {
                        ContentUnavailableView(
                            "No radio yet", systemImage: radioSymbol,
                            description: Text("Choose “Go to radio” in the menu of a track."))
                    }
                }
            }
        }
        .page()
        .navigationTitle("Radio")
        .navigationBarTitleDisplayMode(.inline)
    }
}

let radioSymbol = "dot.radiowaves.left.and.right"

private struct RadioList: View {
    let radio: Radio
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(\.palette) private var palette
    @Environment(Navigator.self) private var navigator
    @State private var seed: Track?
    @State private var makesPlaylist = false
    /// How many songs there were when the user asked for more.
    @State private var songsBefore: Int?

    private struct Key: Hashable { var id: Int, changes: Int, online: Bool }

    private var context: PlayerContext { PlayerContext(type: PlayerContext.radio, id: radio.seedTrackId) }
    private var isActive: Bool { player.role != .party && player.context == context }
    private var tracks: [Track] {
        (seed?.id == radio.seedTrackId ? [seed].compactMap { $0 } : []) + radio.entries.compactMap(\.track)
    }

    var body: some View {
        List {
            head.plainRow()
            if let unkept = radio.unkept { allSongs(unkept).plainRow() }
            if let notice = noticeText {
                Text(notice).style(.second).padding(14).frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette(.raised), in: .rect(cornerRadius: 16))
                    .plainRow()
            }
            if radio.starting {
                HStack(spacing: 12) {
                    ProgressView()
                    Text("Looking for songs that fit…").style(.second).foregroundStyle(palette(.muted))
                }
                .plainRow()
            }
            ForEach(radio.entries) { entry in
                row(entry).plainRow()
            }
            if radio.unkept != nil && !radio.starting { moreSongs.plainRow() }
        }
        .listStyle(.plain)
        .buttonStyle(.plain)
        .sheet(isPresented: $makesPlaylist) {
            RadioPlaylist(radio: radio) { navigator.open(.playlist($0.id)) }
        }
        .task(id: Key(id: radio.seedTrackId, changes: account.live.count(["library"]), online: account.connectivity.online)) {
            if let track: Track = await account.fetch("/api/tracks/\(radio.seedTrackId)") { seed = track }
        }
    }

    private var head: some View {
        ListHead(
            title: radio.title, second: "\(radio.artist)",
            note: String(localized: "New songs disappear after two days unless you keep them."), tracks: nil
        ) {
            if let seed, seed.id == radio.seedTrackId {
                Cover(seed, large: true, radius: 16)
            } else {
                Image(systemName: radioSymbol).font(.system(size: 48)).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        } actions: {
            // A party plays no private songs, which the ones of a radio are.
            if player.role != .party {
                Button(action: toggle) {
                    if isActive && player.isPlaying {
                        Label("Pause", systemImage: "pause.fill")
                    } else {
                        Label("Play", systemImage: "play.fill")
                    }
                }
                .buttonStyle(MainButtonStyle())
                .disabled(!tracks.contains(where: account.sync.isPlayable))
                .accessibilityIdentifier("play-radio")
            }
            if let seed {
                RouteButton(route: .artist(seed.artist.id)) { Image(systemName: "person") }
                    .buttonStyle(QuietButtonStyle())
                    .accessibilityLabel("Go to artist")
            }
        }
    }

    /// What counts for the whole radio. Below each other where the texts are too long for one line.
    private func allSongs(_ unkept: Int) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { allSongsButtons(unkept) }
            VStack(alignment: .leading, spacing: 8) { allSongsButtons(unkept) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .disabled(!account.connectivity.online)
    }

    @ViewBuilder private func allSongsButtons(_ unkept: Int) -> some View {
        if unkept > 0 {
            Button { account.keepRadio(radio) } label: {
                Label("Keep all", systemImage: "bookmark").fixedSize()
            }
            .buttonStyle(QuietButtonStyle())
            .accessibilityIdentifier("keep-all")
        }
        if !radio.entries.isEmpty {
            Button { makesPlaylist = true } label: {
                Label("Make a playlist", systemImage: "music.note.list").fixedSize()
            }
            .buttonStyle(QuietButtonStyle())
            .accessibilityIdentifier("radio-playlist")
        }
    }

    /// Makes the radio longer, as often as the user likes.
    private var moreSongs: some View {
        VStack(spacing: 12) {
            if radio.extending == true {
                ProgressView().frame(minHeight: 44)
            } else {
                Button {
                    songsBefore = radio.entries.count
                    account.extendRadio(radio)
                } label: {
                    Label("More songs", systemImage: "plus")
                }
                .buttonStyle(QuietButtonStyle())
                .disabled(!account.connectivity.online)
                .accessibilityIdentifier("more-songs")
                // The notice at the top may be far away from the button.
                if let notice = noticeText, songsBefore == radio.entries.count {
                    Text(notice).style(.second).foregroundStyle(palette(.muted)).multilineTextAlignment(.center)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
    }

    @ViewBuilder private func row(_ entry: RadioEntry) -> some View {
        if let track = entry.track {
            TrackRow(track: track, entry: entry) { play(track) }
        } else {
            HStack(spacing: 12) {
                ResultRow(title: entry.title, second: entry.artists.joined(separator: ", ")) {
                    ForeignCover(url: entry.thumbnailUrl)
                }
                .opacity(0.45)
                if entry.state == "loading" { ProgressView().accessibilityLabel("Is being downloaded") }
            }
        }
    }

    private var noticeText: LocalizedStringKey? {
        switch radio.notice {
        case "youtube_blocked":
            return "YouTube is limiting the server right now. Until that is over, the radio plays songs of the library."
        case "youtube_unavailable":
            return "YouTube Music does not answer right now. Until it does, the radio plays songs of the library."
        case "no_match":
            return "YouTube Music does not have this song, so it knows nothing that fits."
        case "no_songs":
            return "There is nothing new that fits right now."
        default:
            return nil
        }
    }

    private func play(_ track: Track) {
        if isActive, let position = player.queue.firstIndex(where: { $0.id == track.id }) {
            account.sync.jump(to: position)
        } else {
            let tracks = tracks
            account.sync.playContext(tracks, at: tracks.firstIndex { $0.id == track.id } ?? 0, context: context)
        }
    }

    private func toggle() {
        if isActive { return account.sync.toggle() }
        // After what was heard already.
        let next = radio.entries.first { $0.track != nil && $0.result == nil }?.track ?? tracks.first
        if let next { play(next) }
    }
}

/// Takes a song that a radio loaded into the library.
struct KeepButton: View {
    let track: Track
    @Environment(Account.self) private var account

    var body: some View {
        Button { account.keep(track) } label: {
            Image(systemName: "bookmark").frame(width: 44, height: 44).contentShape(.rect)
        }
        .disabled(!account.connectivity.online)
        .accessibilityLabel("Keep")
        .accessibilityIdentifier("keep-\(track.title)")
    }
}

/// In the head of the player: which radio plays, and the way to its page.
struct RadioLine: View {
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(Navigator.self) private var navigator
    @State private var radio: Radio?

    private struct Key: Hashable { var id: Int?, changes: Int, online: Bool }

    private var name: String {
        guard let radio, radio.seedTrackId == player.context.id else { return String(localized: "Radio") }
        return String(localized: "Radio: \(radio.title)")
    }

    var body: some View {
        Button { navigator.open(.radio) } label: {
            PlaceLine(fallback: name).frame(minHeight: 44).contentShape(.rect)
        }
        .accessibilityIdentifier("open-radio")
        .task(id: Key(id: player.context.id, changes: account.live.count(["radio"]), online: account.connectivity.online)) {
            if let last: Radio? = await account.fetch(Radio.path) { radio = last }
        }
    }
}
