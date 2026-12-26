import HomejamCore
import SwiftUI

/// One track in a list. A tap plays the list from here; holding it, or the button, opens the menu.
struct TrackRow: View {
    let track: Track
    var number: Int?
    var showsCover = true
    /// Only for tracks of a playlist.
    var remove: (() -> Void)?
    /// Only on the page of the radio.
    var entry: RadioEntry?
    let play: () -> Void

    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(Downloads.self) private var downloads
    @Environment(\.palette) private var palette
    @Environment(\.editMode) private var editMode
    @State private var addsToPlaylist = false

    private var isEdited: Bool { editMode?.wrappedValue.isEditing == true }
    private var isCurrent: Bool { player.current?.id == track.id }
    private var isPlayable: Bool {
        track.isReady && (account.connectivity.online || downloads.stored[track.youtubeId] != nil)
    }

    var body: some View {
        HStack(spacing: 12) {
            Button {
                if isCurrent { account.sync.toggle() } else { play() }
            } label: {
                HStack(spacing: 12) {
                    if showsCover {
                        Cover(track).frame(width: 48, height: 48).overlay { if isCurrent { mark } }
                    } else {
                        Group {
                            if isCurrent {
                                PlayingBars(isPlaying: player.isPlaying)
                            } else {
                                Text(verbatim: number.map(String.init) ?? "").style(.second).monospacedDigit()
                                    .foregroundStyle(palette(.muted))
                            }
                        }
                        .frame(width: 28, height: 48)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(track.title).style(.title).foregroundStyle(palette(isCurrent ? .accent : .text))
                        HStack(spacing: 4) {
                            if downloads.stored[track.youtubeId] != nil {
                                Image(systemName: "arrow.down.circle.fill").imageScale(.small)
                                    .accessibilityLabel("Downloaded")
                            }
                            if track.isPrivate && !account.isBorrowed(track) { PrivateMark() }
                            if let entry { labels(of: entry) }
                            track.isReady ? Text(verbatim: track.artist.name) : Text(statusText)
                        }
                        .style(.second)
                        .foregroundStyle(palette(.muted))
                    }
                    .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .disabled(!isPlayable)
            .accessibilityIdentifier("track-\(track.title)")
            if account.isLiked(track) {
                Image(systemName: "heart.fill").imageScale(.small).foregroundStyle(palette(.accent))
                    .accessibilityLabel("Liked")
            }
            if entry?.new == true {
                if account.isBorrowed(track) {
                    KeepButton(track: track)
                } else {
                    Image(systemName: "checkmark").foregroundStyle(palette(.muted)).frame(width: 44, height: 44)
                        .accessibilityLabel("Kept")
                }
            }
            Menu { menu } label: {
                Image(systemName: "ellipsis").frame(width: 36, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .foregroundStyle(palette(.muted))
            .accessibilityLabel("More")
        }
        .buttonStyle(SwipedRowButtonStyle())
        .opacity(isPlayable ? 1 : 0.45)
        .contextMenu { menu }
        .queueSwipe(track.isReady && !isEdited ? { account.addToQueue([track]) } : nil) { otherSwipes }
        .sheet(isPresented: $addsToPlaylist) { AddToPlaylist(tracks: [track]) }
    }

    private var statusText: LocalizedStringKey {
        track.status == "failed" ? "Could not be downloaded" : "Is being downloaded"
    }

    @ViewBuilder private func labels(of entry: RadioEntry) -> some View {
        if entry.new && account.isBorrowed(track) {
            Text("New").style(.small).foregroundStyle(palette(.text))
                .padding(.horizontal, 7).padding(.vertical, 1)
                .background(palette(.hover), in: .capsule)
        }
        if entry.result == "skipped" {
            Text("Skipped")
            Text(verbatim: "·")
        }
    }

    private var mark: some View {
        ZStack {
            Color.black.opacity(0.5)
            PlayingBars(isPlaying: player.isPlaying).environment(\.palette, Palette(hue: palette.hue, tint: palette.tint, dark: true))
        }
        .clipShape(.rect(cornerRadius: 12))
    }

    /// The one thing besides queueing that somebody most likely wants here; the menu has the rest.
    @ViewBuilder private var otherSwipes: some View {
        if let remove {
            // The list makes no button of its own for `onDelete` any more. While it is edited, the minus of the row opens this one.
            Button("Remove", systemImage: "minus.circle", role: .destructive, action: remove)
        } else if account.isBorrowed(track) && account.connectivity.online {
            Button("Keep", systemImage: "bookmark") { account.keep(track) }.tint(palette.swipeSecond)
        } else {
            Button(
                account.isLiked(track) ? "Remove from liked songs" : "Like",
                systemImage: account.isLiked(track) ? "heart.slash" : "heart"
            ) { account.toggleLike(track) }
            .tint(palette.swipeSecond)
        }
    }

    @ViewBuilder private var menu: some View {
        TrackMenu(track: track, remove: remove, addToPlaylist: { addsToPlaylist = true })
    }
}

/// Small lock at a private track or import.
struct PrivateMark: View {
    var body: some View {
        Image(systemName: "lock.fill").imageScale(.small).accessibilityLabel("Only you see this")
    }
}

struct TrackMenu: View {
    let track: Track
    var remove: (() -> Void)?
    let addToPlaylist: () -> Void
    @Environment(Account.self) private var account
    @Environment(Downloads.self) private var downloads
    @Environment(Navigator.self) private var navigator

    /// Loaded by the radio: it may be gone in two days, so there is nothing to download yet.
    private var isBorrowed: Bool { account.isBorrowed(track) }

    var body: some View {
        if isBorrowed {
            Button("Keep", systemImage: "bookmark") { account.keep(track) }.disabled(!account.connectivity.online)
        }
        Group {
            Button("Play next", systemImage: "text.line.first.and.arrowtriangle.forward") {
                account.sync.playNext([track])
                if account.player.role == .party { return }
                account.toast = Toast(text: String(localized: "Plays next"))
            }
            Button("Add to queue", systemImage: "text.line.last.and.arrowtriangle.forward") { account.addToQueue([track]) }
        }
        .disabled(!track.isReady)
        Divider()
        Button(
            account.isLiked(track) ? "Remove from liked songs" : "Like",
            systemImage: account.isLiked(track) ? "heart.slash" : "heart"
        ) { account.toggleLike(track) }
        Button("Add to playlist…", systemImage: "text.badge.plus", action: addToPlaylist)
        download
        if let remove {
            Button("Remove from this playlist", systemImage: "minus.circle", role: .destructive, action: remove)
        }
        Divider()
        Button("Go to artist", systemImage: "person") { navigator.open(.artist(track.artist.id)) }
        if let album = track.album, !isBorrowed {
            Button("Go to album", systemImage: "square.stack") { navigator.open(.album(album.id)) }
        }
        Button("Go to radio", systemImage: radioSymbol) {
            account.startRadio(track)
            navigator.open(.radio(track.id))
        }
        .disabled(!account.canStartRadio(track))
        if track.isReady {
            Button("Sounds similar", systemImage: "waveform") { navigator.open(.similar(track.id)) }
                .disabled(!account.connectivity.online)
        }
    }

    @ViewBuilder private var download: some View {
        let source = OfflineSource(track: track)
        if downloads.plan.contains(source.id) {
            Button("Remove the download", systemImage: "xmark.circle") { downloads.set(source, on: false) }
        } else if !isBorrowed {
            Button("Download", systemImage: "arrow.down.circle") {
                downloads.set(source, on: true)
                account.toast = Toast(
                    text: downloads.waitsForWifi
                        ? String(localized: "Will be downloaded over Wi-Fi") : String(localized: "Is being downloaded"))
            }
            .disabled(!track.isReady || !account.connectivity.online)
        }
    }
}

/// Moves while the current track plays, stands still when it is paused.
struct PlayingBars: View {
    let isPlaying: Bool
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 20, paused: !isPlaying || reduceMotion)) { context in
            let time = context.date.timeIntervalSinceReferenceDate
            HStack(alignment: .bottom, spacing: 3) {
                ForEach(0..<3) { bar in
                    let height = isPlaying && !reduceMotion ? 0.55 + 0.45 * sin(time * (5 + Double(bar) * 1.7) + Double(bar) * 2) : 0.4
                    Capsule().frame(width: 3, height: 16 * max(0.2, height))
                }
            }
            .frame(height: 16, alignment: .bottom)
        }
        .foregroundStyle(palette(.accent))
        .accessibilityLabel(isPlaying ? "Is playing" : "Paused")
    }
}

/// Big buttons at the head of a list.
struct PlayButtons: View {
    let tracks: [Track]
    let context: PlayerContext
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player

    private var isThis: Bool {
        player.current != nil && context.id != nil && player.context == context
            || context.type == "liked" && player.context.type == "liked"
    }

    var body: some View {
        if player.role == .party {
            Button { account.sync.addToQueue(tracks) } label: { Label("Add to the party", systemImage: "plus") }
                .buttonStyle(MainButtonStyle())
        } else {
            buttons
        }
    }

    @ViewBuilder private var buttons: some View {
        Button {
            if isThis { account.sync.toggle() } else { account.sync.playAll(tracks, context: context) }
        } label: {
            if isThis && player.isPlaying {
                Label("Pause", systemImage: "pause.fill")
            } else {
                Label("Play", systemImage: "play.fill")
            }
        }
        .buttonStyle(MainButtonStyle())
        .accessibilityIdentifier("play-all")
        // The same switch as in the player: it never starts or changes the track.
        let mode = player.shuffleMode(in: context)
        Button { account.sync.setShuffle(mode.next(in: context)) } label: { ShuffleSymbol(mode: mode) }
            .buttonStyle(QuietButtonStyle(active: mode != .off))
            .accessibilityLabel(mode.label)
            .accessibilityAddTraits(mode == .off ? [] : .isSelected)
    }
}

/// Keeps a list on the device.
struct DownloadButton: View {
    let source: OfflineSource
    @Environment(Account.self) private var account
    @Environment(Downloads.self) private var downloads
    @Environment(\.palette) private var palette
    @State private var asks = false

    var body: some View {
        let progress = downloads.progress(source.id)
        Button {
            if progress == nil {
                downloads.set(source, on: true)
                if downloads.waitsForWifi { account.toast = Toast(text: String(localized: "Will be downloaded over Wi-Fi")) }
            } else {
                asks = true
            }
        } label: {
            if let progress, progress.done < progress.total {
                ProgressView(value: Double(progress.done), total: Double(max(1, progress.total)))
                    .progressViewStyle(RingStyle())
                    .frame(width: 20, height: 20)
            } else {
                Image(systemName: progress == nil ? "arrow.down" : "checkmark")
            }
        }
        .disabled(progress == nil && (downloads.paused || source.isLocal))
        .buttonStyle(QuietButtonStyle(active: progress != nil && progress!.done == progress!.total))
        .accessibilityLabel(label(progress))
        .accessibilityIdentifier("download")
        .confirmationDialog("Remove the download?", isPresented: $asks, titleVisibility: .visible) {
            Button("Remove", role: .destructive) { downloads.set(source, on: false) }
        } message: {
            Text("The tracks are deleted from this device. They stay on the server.")
        }
    }

    private func label(_ progress: (done: Int, total: Int)?) -> LocalizedStringKey {
        guard let progress else { return "Download" }
        return progress.done < progress.total ? "Is being downloaded" : "Downloaded"
    }
}

struct RingStyle: ProgressViewStyle {
    @Environment(\.palette) private var palette

    func makeBody(configuration: Configuration) -> some View {
        ZStack {
            Circle().stroke(palette(.muted).opacity(0.3), lineWidth: 3)
            Circle().trim(from: 0, to: configuration.fractionCompleted ?? 0)
                .stroke(palette(.accent), style: StrokeStyle(lineWidth: 3, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
    }
}

struct AddToPlaylist: View {
    let tracks: [Track]
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var creates = false

    var body: some View {
        NavigationStack {
            Loaded(path: "/api/playlists?scope=library", topics: ["playlists"]) { (lists: [Playlist]) in
                List {
                    Button { creates = true } label: {
                        Label("New playlist", systemImage: "plus").style(.title).frame(minHeight: 48)
                    }
                    .plainRow()
                    ForEach(lists.filter(\.canAdd)) { list in
                        Button { add(to: list) } label: { PlaylistRow(list: list) }.plainRow()
                    }
                }
                .listStyle(.plain)
            }
            .buttonStyle(.plain)
            .page()
            .navigationTitle("Add to playlist")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .sheet(isPresented: $creates) {
            PlaylistForm { created in add(to: created) }
        }
    }

    private func add(to list: Playlist) {
        dismiss()
        Task {
            do {
                var isNew = false
                for track in tracks {
                    if try await account.changes.add(track, to: list.id) { isNew = true }
                }
                account.live.bump(["playlists"])
                for track in tracks { account.sync.acceptSuggestion(track.id, to: PlayerContext(type: "playlist", id: list.id)) }
                account.toast = Toast(
                    text: isNew
                        ? String(localized: "Added to “\(list.name)”")
                        : String(localized: "Already in “\(list.name)”"))
            } catch { account.toast = Toast(text: errorText(error)) }
        }
    }
}
