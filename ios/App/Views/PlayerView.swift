import AVKit
import HomejamCore
import SwiftUI

/// Above the tab bar on every page.
struct MiniPlayer: View {
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(Navigator.self) private var navigator
    @Environment(\.palette) private var palette
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement
    @State private var swipe = TrackSwipe()

    var body: some View {
        HStack(spacing: 10) {
            Button { if player.current != nil && !swipe.isMoving { navigator.showsPlayer = true } } label: {
                HStack(spacing: 10) {
                    if let track = player.current {
                        Cover(track, radius: 8).frame(width: 34, height: 34)
                        TrackStrip(swipe: swipe, track: track) { shown, isCurrent in
                            VStack(alignment: .leading, spacing: 0) {
                                Text(shown.title).font(.custom("Instrument Sans", size: 15, relativeTo: .body).weight(.semibold))
                                if placement != .inline {
                                    if isCurrent {
                                        PlaceLine(fallback: shown.artist.name).style(.small)
                                    } else {
                                        Text(shown.artist.name).style(.small).foregroundStyle(palette(.muted))
                                    }
                                }
                            }
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .clipped()
                    } else {
                        Text("Nothing is playing").style(.second).foregroundStyle(palette(.muted))
                        Spacer(minLength: 0)
                    }
                }
                .contentShape(.rect)
            }
            .accessibilityIdentifier("mini-player")
            if player.current != nil {
                Button { account.sync.toggle() } label: {
                    Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                        .font(.title3).frame(width: 40, height: 40).contentShape(.rect)
                }
                .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
                .accessibilityIdentifier("mini-toggle")
                if placement != .inline {
                    Button { account.sync.next() } label: {
                        Image(systemName: "forward.fill").font(.body).frame(width: 36, height: 40).contentShape(.rect)
                    }
                    .accessibilityLabel("Next track")
                }
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette(.text))
        .padding(.horizontal, 12)
        .contentShape(.rect)
        .gesture(swipe.pan(account.sync, player))
        .sensoryFeedback(.selection, trigger: swipe.changes)
    }
}

/// The device that plays, when it is another one, or that the music waits for the network.
struct PlaceLine: View {
    let fallback: String
    @Environment(PlayerModel.self) private var player
    @Environment(\.palette) private var palette

    var body: some View {
        if let pending = player.pendingTarget {
            Text("Moving to \(pending.name)…").foregroundStyle(palette(.accent))
        } else if player.waitingForNetwork {
            Text("Waiting for connection…").foregroundStyle(palette(.accent))
        } else if player.role == .party {
            Label("Party", systemImage: "party.popper").foregroundStyle(palette(.accent))
        } else if player.role == .remote, let target = player.target {
            Label(target.name, systemImage: deviceSymbol(target.type)).foregroundStyle(palette(.accent))
        } else {
            Text(fallback).foregroundStyle(palette(.muted))
        }
    }
}

struct PlayerView: View {
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(Navigator.self) private var navigator
    @Environment(\.palette) private var palette
    @State private var sheet: Sheet?
    @State private var addsToPlaylist = false
    @State private var swipe = TrackSwipe()
    /// The playlist that a suggestion can be added to.
    @State private var list: Playlist?

    private enum Sheet: String, Identifiable {
        case queue, devices
        var id: String { rawValue }
    }

    var body: some View {
        GeometryReader { screen in
            VStack(spacing: 0) {
                head
                Spacer(minLength: 12)
                if let track = player.current {
                    // The neighbors wait outside of the screen.
                    TrackStrip(swipe: swipe, track: track, span: screen.size.width) { shown, _ in
                        Cover(shown, large: true, radius: 24)
                            .shadow(color: .black.opacity(0.35), radius: 24, y: 14)
                    }
                    .frame(maxWidth: min(480, screen.size.height * 0.48))
                    .contentShape(.rect)
                    .gesture(swipe.pan(account.sync, player))
                    .sensoryFeedback(.selection, trigger: swipe.changes)
                    .accessibilityElement()
                    .accessibilityLabel(track.title)
                    .accessibilityIdentifier("player-cover")
                    .scaleEffect(player.isPlaying ? 1 : 0.93)
                    .animation(.spring(duration: 0.4), value: player.isPlaying)
                    Spacer(minLength: 16)
                    title(track)
                    Scrubber().padding(.top, 18)
                    controls.padding(.top, 10)
                }
                Spacer(minLength: 16)
                foot
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 8)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette(.text))
        .background {
            LinearGradient(colors: [palette(.hero), palette(.heroEnd), palette(.canvas)], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
        }
        .sheet(item: $sheet) { sheet in
            Group {
                switch sheet {
                case .queue: QueueView()
                case .devices: DevicesView()
                }
            }
            .presentationDetents([.medium, .large])
            .environment(\.palette, palette)
            .tint(palette(.accent))
        }
        .sheet(isPresented: $addsToPlaylist) {
            if let track = player.current { AddToPlaylist(tracks: [track]).environment(\.palette, palette) }
        }
        .modifier(PlayingList(list: $list))
        .onChange(of: player.current == nil) { _, isEmpty in if isEmpty { navigator.showsPlayer = false } }
    }

    private var head: some View {
        HStack {
            Button { navigator.showsPlayer = false } label: {
                Image(systemName: "chevron.down").font(.title3.weight(.semibold)).frame(width: 44, height: 44).contentShape(.rect)
            }
            .accessibilityLabel("Close")
            .accessibilityIdentifier("close-player")
            Spacer()
            Group {
                if player.context.type == PlayerContext.radio && player.role != .party {
                    RadioLine()
                } else {
                    PlaceLine(fallback: player.current?.album?.title ?? "")
                }
            }
            .style(.second).lineLimit(1)
            Spacer()
            if let track = player.current {
                Menu {
                    TrackMenu(track: track, addToPlaylist: { addsToPlaylist = true })
                } label: {
                    Image(systemName: "ellipsis").font(.title3).frame(width: 44, height: 44).contentShape(.rect)
                }
                .accessibilityLabel("More")
            }
        }
    }

    private func title(_ track: Track) -> some View {
        let suggested = player.isSuggestion(at: player.index)
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(track.title).font(.custom("Instrument Sans", size: 24, relativeTo: .title).weight(.semibold)).tracking(-0.4)
                    .accessibilityIdentifier("player-title")
                Button { navigator.open(.artist(track.artist.id)) } label: {
                    Text(track.artist.name).font(.custom("Instrument Sans", size: 17, relativeTo: .body)).opacity(0.8)
                }
                if suggested { Label("Suggestion", systemImage: "sparkle").font(.caption).foregroundStyle(palette(.accent)) }
                if let source = track.sourceAudio {
                    Text("Source · \(source.format)").font(.caption).foregroundStyle(palette(.muted))
                }
            }
            .lineLimit(1)
            Spacer(minLength: 0)
            if account.isBorrowed(track) { KeepButton(track: track).font(.title2) }
            if suggested { KeepSuggestionButton(track: track, list: list, hasHeart: true).font(.title2) }
            Button { account.toggleLike(track) } label: {
                Image(systemName: account.isLiked(track) ? "heart.fill" : "heart")
                    .font(.title2)
                    .foregroundStyle(palette(account.isLiked(track) ? .accent : .text))
                    .symbolEffect(.bounce, value: account.isLiked(track))
                    .frame(width: 44, height: 44).contentShape(.rect)
            }
            .accessibilityLabel(account.isLiked(track) ? "Remove from liked songs" : "Like")
            .accessibilityIdentifier("like")
        }
    }

    private var controls: some View {
        HStack {
            // Older servers have no shuffle and repeat in a party.
            let hasModes = player.role != .party || account.party.party?.shuffle != nil
            let mode = player.shuffleMode(in: player.context)
            toggle(ShuffleSymbol(mode: mode), on: mode != .off) { account.sync.setShuffle(mode.next(in: player.context)) }
                .accessibilityLabel(mode.label)
                .opacity(hasModes ? 1 : 0)
                .disabled(!hasModes)
            Spacer()
            Button { account.sync.previous() } label: {
                Image(systemName: "backward.fill").font(.title).frame(width: 56, height: 56).contentShape(.rect)
            }
            .accessibilityLabel("Previous track")
            Spacer()
            Button { account.sync.toggle() } label: {
                Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                    .font(.system(size: 30))
                    .contentTransition(.symbolEffect(.replace))
                    .foregroundStyle(palette(.onAccent))
                    .frame(width: 76, height: 76)
                    .background(palette(.accent), in: .circle)
            }
            .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
            .accessibilityIdentifier("player-toggle")
            Spacer()
            Button { account.sync.next() } label: {
                Image(systemName: "forward.fill").font(.title).frame(width: 56, height: 56).contentShape(.rect)
            }
            .accessibilityLabel("Next track")
            .accessibilityIdentifier("player-next")
            Spacer()
            toggle(Image(systemName: player.repeatMode == .one ? "repeat.1" : "repeat"), on: player.repeatMode != .off) {
                let modes = RepeatMode.allCases
                account.sync.setRepeat(modes[(modes.firstIndex(of: player.repeatMode)! + 1) % modes.count])
            }
            .accessibilityLabel("Repeat")
            .opacity(hasModes ? 1 : 0)
            .disabled(!hasModes)
        }
        .sensoryFeedback(.selection, trigger: player.isPlaying)
    }

    private func toggle(_ symbol: some View, on: Bool, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            symbol
                .font(.title3.weight(.semibold))
                .foregroundStyle(palette(on ? .accent : .text))
                .opacity(on ? 1 : 0.7)
                .frame(width: 44, height: 44).contentShape(.rect)
        }
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var foot: some View {
        HStack {
            Button { sheet = .devices } label: {
                HStack(spacing: 8) {
                    Image(systemName: player.role == .party
                        ? "party.popper" : deviceSymbol(player.role == .remote ? player.target?.type ?? "" : "phone"))
                    Group {
                        if player.role == .party {
                            Text("Party")
                        } else if player.role == .remote, let target = player.target { Text(target.name) } else { Text("This device") }
                    }
                    .style(.second).lineLimit(1)
                }
                .frame(minHeight: 44).contentShape(.rect)
            }
            .foregroundStyle(palette(player.role == .local ? .text : .accent))
            .accessibilityIdentifier("devices")
            Spacer()
            if account.makesSound {
                RoutePicker(color: UIColor(palette(.text)), active: UIColor(palette(.accent))).frame(width: 44, height: 44)
            }
            if let track = player.current {
                Button {
                    account.startRadio(track)
                    navigator.open(.radio(track.id))
                } label: {
                    Image(systemName: radioSymbol).font(.title3).frame(width: 44, height: 44).contentShape(.rect)
                }
                .disabled(!account.canStartRadio(track))
                .opacity(account.canStartRadio(track) ? 1 : 0.4)
                .accessibilityLabel("Go to radio")
                .accessibilityIdentifier("start-radio")
            }
            Button { sheet = .queue } label: {
                Image(systemName: "list.bullet").font(.title3).frame(width: 44, height: 44).contentShape(.rect)
            }
            .accessibilityLabel("Next up")
            .accessibilityIdentifier("queue")
        }
    }
}

/// AirPlay and Bluetooth, the way of the system.
private struct RoutePicker: UIViewRepresentable {
    let color: UIColor
    let active: UIColor

    func makeUIView(context: Context) -> AVRoutePickerView {
        let view = AVRoutePickerView()
        view.prioritizesVideoDevices = false
        return view
    }

    func updateUIView(_ view: AVRoutePickerView, context: Context) {
        view.tintColor = color
        view.activeTintColor = active
    }
}

struct Scrubber: View {
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(\.palette) private var palette
    /// Where the finger is.
    @State private var dragged: Double?

    var body: some View {
        let total = Double(max(1, player.durationMs))
        let share = dragged ?? min(1, Double(player.positionMs) / total)
        VStack(spacing: 6) {
            GeometryReader { area in
                ZStack(alignment: .leading) {
                    Capsule().fill(palette(.text).opacity(0.2))
                    Capsule().fill(palette(.accent)).frame(width: max(6, area.size.width * share))
                }
                .frame(height: dragged == nil ? 6 : 12)
                .frame(maxHeight: .infinity)
                .contentShape(.rect)
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { dragged = min(1, max(0, $0.location.x / area.size.width)) }
                        .onEnded { _ in
                            if let dragged { account.sync.seek(toMs: Int(dragged * total)) }
                            dragged = nil
                        }
                )
                .animation(.snappy(duration: 0.2), value: dragged == nil)
            }
            .frame(height: 28)
            HStack {
                Text(verbatim: duration(ms: Int(share * total)))
                Spacer()
                Text(verbatim: duration(ms: player.durationMs))
            }
            .style(.small)
            .monospacedDigit()
            .opacity(0.8)
        }
        .disabled(player.durationMs == 0)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Position")
        .accessibilityValue(Text(verbatim: "\(duration(ms: player.positionMs)) / \(duration(ms: player.durationMs))"))
        .accessibilityAdjustableAction { direction in
            let step = direction == .increment ? 10_000 : -10_000
            account.sync.seek(toMs: min(player.durationMs, player.positionMs + step))
        }
        .accessibilityIdentifier("scrubber")
    }
}

struct QueueView: View {
    /// The playlist that suggestions can be added to.
    @State private var list: Playlist?
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let track = player.current {
                    Section { row(track, at: player.index) } header: { Text("Now playing").style(.second) }
                }
                let upcoming = Array(player.upcoming)
                let queued = min(player.upcomingQueued, upcoming.count)
                section("In the queue", upcoming, 0..<queued) { account.sync.clearUpcoming(.queued) }
                section(queued > 0 ? "Then" : "Next up", upcoming, queued..<upcoming.count) {
                    account.sync.clearUpcoming(.context)
                }
                if player.upcoming.isEmpty {
                    Text("Nothing comes after this track.").style(.second).foregroundStyle(palette(.muted)).plainRow()
                }
            }
            .listStyle(.plain)
            .environment(\.editMode, .constant(.active))
            .modifier(PlayingList(list: $list))
            .page()
            .navigationTitle("Queue")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .buttonStyle(.plain)
    }

    /// The part `range` of what comes next; what the user queued stands apart from the playlist or album.
    @ViewBuilder private func section(
        _ title: LocalizedStringKey, _ upcoming: [Track], _ range: Range<Int>, clear: @escaping () -> Void
    ) -> some View {
        let start = player.index + 1 + range.lowerBound
        if !range.isEmpty {
            Section {
                // A track can be in the queue twice, so its place belongs to its identity.
                ForEach(Array(upcoming[range].enumerated()), id: \.offset) { offset, track in
                    row(track, at: start + offset)
                }
                .onMove { from, to in
                    guard let first = from.first else { return }
                    account.sync.move(from: start + first, to: start + (to > first ? to - 1 : to))
                }
                .onDelete { offsets in
                    for offset in offsets.sorted(by: >) { account.sync.remove(at: start + offset) }
                }
            } header: {
                HStack {
                    Text(title).style(.second)
                    Spacer()
                    Button("Clear", action: clear).style(.second).foregroundStyle(palette(.accent))
                }
            }
        }
    }

    /// In a party also who added the song.
    private func second(_ track: Track, at index: Int) -> String {
        if player.isSuggestion(at: index) { return String(localized: "Suggestion") + " · " + track.artist.name }
        guard player.role == .party, account.party.entries.indices.contains(index),
            let by = account.party.entries[index].addedBy
        else { return track.artist.name }
        return track.artist.name + " · " + (by.name ?? String(localized: "Anonymous guest"))
    }

    private func row(_ track: Track, at index: Int) -> some View {
        HStack(spacing: 0) {
            Button { account.sync.jump(to: index) } label: {
                ResultRow(title: track.title, second: second(track, at: index)) { Cover(track) }
            }
            .accessibilityIdentifier("queue-\(track.title)")
            if player.isSuggestion(at: index) { KeepSuggestionButton(track: track, list: list) }
        }
        .plainRow()
        .deleteDisabled(index == player.index)
        .moveDisabled(index == player.index)
    }
}

func deviceSymbol(_ type: String) -> String {
    switch type {
    case "phone": "iphone"
    case "tablet": "ipad"
    case "desktop": "desktopcomputer"
    case "cast", "sonos", "dlna", "snapcast", "player": "hifispeaker"
    default: "hifispeaker"
    }
}

struct DevicesView: View {
    @Environment(Account.self) private var account
    @Environment(PlayerModel.self) private var player
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if let party = account.party.party { PartyPanel(party: party) } else { devices }
            }
            .page()
            .navigationTitle(account.party.party == nil ? "Devices" : "Party")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .buttonStyle(.plain)
    }

    private var devices: some View {
        Loaded(path: "/api/devices", topics: ["devices"], also: player.target?.id ?? "") { (devices: [Device]) in
            List {
                row(
                    name: account.deviceName, second: "This device", symbol: "iphone",
                    active: player.role == .local, enabled: true
                ) {
                    if player.role == .remote { move { try await account.sync.transferHere() } }
                }
                ForEach(devices.filter { $0.id != account.api.clientId }) { device in
                    let active = player.role == .remote && player.target?.id == device.id
                    row(
                        name: device.name, second: device.online ? nil : "Not reachable",
                        symbol: deviceSymbol(device.type), active: active, enabled: device.online
                    ) {
                        if !active { move { try await account.sync.transfer(kind: device.kind, id: device.id) } }
                    }
                }
                if player.role == .remote, let volume = player.target?.volume {
                    HStack(spacing: 12) {
                        Image(systemName: "speaker.fill")
                        Slider(value: Binding { volume } set: { account.sync.setVolume($0) }, in: 0...1)
                            .accessibilityLabel("Volume")
                        Image(systemName: "speaker.wave.3.fill")
                    }
                    .foregroundStyle(palette(.muted))
                    .padding(.vertical, 8)
                    .plainRow()
                }
                PartyEntrance()
            }
            .listStyle(.plain)
        }
    }

    private func move(_ run: @escaping @MainActor () async throws -> Void) {
        account.attempt(run)
        dismiss()
    }

    private func row(
        name: String, second: LocalizedStringKey?, symbol: String, active: Bool, enabled: Bool,
        _ run: @escaping () -> Void
    ) -> some View {
        Button(action: run) {
            HStack(spacing: 14) {
                Image(systemName: symbol).font(.title3).frame(width: 32)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: name).style(.title).lineLimit(1)
                    if active { Text("Active").style(.second) } else if let second { Text(second).style(.second) }
                }
                Spacer(minLength: 0)
                if active { PlayingBars(isPlaying: player.isPlaying) }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 60)
            .background { if active { RoundedRectangle(cornerRadius: 16).fill(palette.hero) } }
            .contentShape(.rect)
        }
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.45)
        .plainRow()
    }
}
