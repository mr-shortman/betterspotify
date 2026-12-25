import HomejamCore
import SwiftUI

/// Remembers the sort order of one list on this device.
@propertyWrapper
struct RememberedSort: DynamicProperty {
    @AppStorage private var stored: String
    let keys: [SortKey]

    /// The first of `keys` is the default.
    init(_ list: String, _ keys: [SortKey]) {
        self.keys = keys
        _stored = AppStorage(wrappedValue: "", "sort.\(list)")
    }

    var wrappedValue: SortChoice { SortChoice(stored, keys: keys) }

    var projectedValue: Binding<SortChoice> {
        let stored = $stored
        let keys = keys
        return Binding { SortChoice(stored.wrappedValue, keys: keys) } set: { stored.wrappedValue = $0.description }
    }
}

/// What a list is sorted by, and in which direction.
struct SortMenu: View {
    @Binding var sort: SortChoice
    let keys: [SortKey]
    /// "Added" means something else for liked songs.
    var addedTitle: LocalizedStringKey = "Date added"

    var body: some View {
        Menu {
            Picker("Sort", selection: Binding { sort.key } set: { sort = SortChoice($0) }) {
                ForEach(keys, id: \.self) { key in Text(title(key)).tag(key) }
            }
            if sort.key != .custom {
                Picker("Order", selection: $sort.ascending) {
                    Text(direction(true)).tag(true)
                    Text(direction(false)).tag(false)
                }
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: sort.key == .custom ? "arrow.up.arrow.down" : sort.ascending ? "arrow.up" : "arrow.down")
                Text(title(sort.key))
            }
            .style(.second)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .accessibilityLabel(Text("Sort"))
        .accessibilityValue(sort.key == .custom ? Text(title(sort.key)) : Text(title(sort.key)) + Text(verbatim: ", ") + Text(direction(sort.ascending)))
        .accessibilityIdentifier("sort-\(keys[0].rawValue)")
    }

    private func title(_ key: SortKey) -> LocalizedStringKey {
        switch key {
        case .custom: "Custom order"
        case .added: addedTitle
        case .title: "Title"
        case .artist: "Artist"
        case .album: "Album"
        case .duration: "Duration"
        case .updated: "Last changed"
        case .played: "Last played"
        case .created: "Created"
        case .name: "Name"
        }
    }

    private func direction(_ ascending: Bool) -> LocalizedStringKey {
        switch sort.key.kind {
        case .date: ascending ? "Oldest first" : "Newest first"
        case .text: ascending ? "A to Z" : "Z to A"
        case .duration: ascending ? "Shortest first" : "Longest first"
        }
    }
}

/// An own copy of a playlist, which no longer follows the original.
struct ForkPlaylist: View {
    let list: PlaylistDetail
    let done: (Playlist) -> Void
    @Environment(\.palette) private var palette
    @State private var name: String

    init(list: PlaylistDetail, done: @escaping (Playlist) -> Void) {
        self.list = list
        self.done = done
        // The copy of an own playlist needs another name to tell them apart.
        let start = String(list.name.prefix(90))
        _name = State(initialValue: list.isOwner ? String(localized: "\(start) (copy)") : list.name)
    }

    var body: some View {
        ToolSheet(title: "Fork playlist", action: "Fork", ready: !trimmed(name).isEmpty) { account in
            struct Body: Encodable { var name: String }
            let copy: Playlist = try await account.api.post(
                "/api/playlists/\(list.id)/fork", Body(name: trimmed(name)))
            return { done(copy) }
        } content: {
            Section {
                TextField("Name", text: $name).accessibilityIdentifier("fork-name")
            } footer: {
                Text("You get your own private copy. Later changes to “\(list.name)” do not reach it.")
                    .foregroundStyle(palette(.muted))
            }
            .listRowBackground(palette(.raised))
        }
    }
}

/// Makes a playlist of a radio, with all of its songs.
struct RadioPlaylist: View {
    let radio: Radio
    let done: (Playlist) -> Void
    @Environment(\.palette) private var palette
    @State private var name: String

    init(radio: Radio, done: @escaping (Playlist) -> Void) {
        self.radio = radio
        self.done = done
        _name = State(initialValue: String("Radio: \(radio.title)".prefix(100)))
    }

    var body: some View {
        ToolSheet(title: "Make a playlist", action: "Create", ready: !trimmed(name).isEmpty) { account in
            struct Body: Encodable { var name: String }
            let made: Playlist = try await account.api.post("\(radio.ownPath)/playlist", Body(name: trimmed(name)))
            account.setKept(radio)
            account.live.bump(["radio", "library"])
            return { done(made) }
        } content: {
            Section {
                TextField("Name", text: $name).accessibilityIdentifier("radio-playlist-name")
            } footer: {
                Text("All songs of the radio stay in your library, also the skipped ones. What is still missing is downloaded. The radio itself stays as it is.")
                    .foregroundStyle(palette(.muted))
            }
            .listRowBackground(palette(.raised))
        }
    }
}

/// Joins a playlist with others of the library, in a new playlist or in this one. The others stay as they are.
struct MergePlaylists: View {
    let list: PlaylistDetail
    let done: (Playlist) -> Void
    @Environment(\.palette) private var palette
    /// In the order they were chosen, which is also the order of their tracks.
    @State private var chosen: [Playlist] = []
    @State private var intoThis = false
    @State private var typedName: String?

    private var name: String {
        typedName ?? String(([list.name] + chosen.map(\.name)).joined(separator: " + ").prefix(100))
    }

    var body: some View {
        ToolSheet(title: "Merge playlists", action: "Merge", ready: !chosen.isEmpty && (intoThis || !trimmed(name).isEmpty)) {
            account in
            struct Body: Encodable { var sourceIds: [Int], targetId: Int? = nil, name: String? = nil }
            let ids = chosen.map(\.id)
            let result: PlaylistMerge = try await account.api.post(
                "/api/playlists/merge",
                intoThis
                    ? Body(sourceIds: ids, targetId: list.id)
                    : Body(sourceIds: [list.id] + ids, name: trimmed(name)))
            account.toast = Toast(
                text: String(localized: "\(result.added) tracks added, \(result.skipped) duplicates skipped"))
            return { done(result.playlist) }
        } content: {
            Section {
                Others(list: list, chosen: $chosen)
            } footer: {
                Text("The other playlists stay as they are, and no track appears twice.").foregroundStyle(palette(.muted))
            }
            .listRowBackground(palette(.raised))
            Section {
                if list.canAdd {
                    Picker("Merge into", selection: $intoThis) {
                        Text("A new playlist").tag(false)
                        Text("This playlist").tag(true)
                    }
                }
                if !intoThis {
                    TextField("Name", text: Binding { name } set: { typedName = $0 })
                        .accessibilityIdentifier("merge-name")
                }
            }
            .listRowBackground(palette(.raised))
        }
    }
}

private struct Others: View {
    let list: PlaylistDetail
    @Binding var chosen: [Playlist]
    @Environment(Account.self) private var account
    @Environment(\.palette) private var palette
    @State private var others: [Playlist]?

    var body: some View {
        // One row holds the task, whatever the list shows.
        Text("Merge with").style(.second).foregroundStyle(palette(.muted)).task {
            let lists: [Playlist]? = await account.fetch("/api/playlists?scope=library")
            others = lists?.filter { $0.id != list.id }
        }
        if let others {
            if others.isEmpty { Text("There are no other playlists in your library.").style(.second) }
            ForEach(others) { other in
                let isChosen = chosen.contains { $0.id == other.id }
                Button {
                    if isChosen { chosen.removeAll { $0.id == other.id } } else { chosen.append(other) }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: isChosen ? "checkmark.circle.fill" : "circle").font(.title3)
                            .foregroundStyle(palette(isChosen ? .accent : .muted))
                        PlaylistRow(list: other)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isChosen ? .isSelected : [])
                .accessibilityIdentifier("merge-\(other.name)")
            }
        } else {
            ProgressView()
        }
    }
}

/// A form with a button that sends it; stays open and says why when the server refuses.
private struct ToolSheet<Content: View>: View {
    let title: LocalizedStringKey
    let action: LocalizedStringKey
    let ready: Bool
    /// Returns what happens once the sheet is closed.
    let send: @MainActor (Account) async throws -> () -> Void
    @ViewBuilder let content: Content
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                content
                if let error { Text(error).foregroundStyle(palette(.danger)).listRowBackground(Color.clear) }
            }
            .page()
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action, action: run).disabled(busy || !ready).accessibilityIdentifier("send")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func run() {
        busy = true
        error = nil
        Task {
            do {
                let finish = try await send(account)
                account.live.bump(["playlists"])
                dismiss()
                finish()
            } catch {
                self.error = errorText(error)
                busy = false
            }
        }
    }
}

private func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespaces) }
