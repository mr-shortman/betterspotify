import HomejamCore
import SwiftUI

struct PlaylistView: View {
    let id: Int
    @Environment(Account.self) private var account
    @Environment(Downloads.self) private var downloads
    @Environment(\.dismiss) private var dismiss
    @Environment(Navigator.self) private var navigator
    @RememberedSort private var sort: SortChoice
    @State private var edits = false
    @State private var forks = false
    @State private var merges = false
    @State private var deletes = false
    /// The new order until the server confirms it.
    @State private var order: [Int]?
    @State private var removed: Set<Int> = []

    init(id: Int) {
        self.id = id
        _sort = RememberedSort("playlist.\(id)", [.custom, .added, .title, .artist, .album, .duration])
    }

    var body: some View {
        Loaded(path: "/api/playlists/\(id)", topics: ["playlists", "library", "likes"]) { (list: PlaylistDetail) in
            let entries = shown(list)
            let tracks = entries.map(\.track)
            // The server would refuse one that it does not know yet.
            let context = list.id < 0 ? PlayerContext() : PlayerContext(type: "playlist", id: list.id)
            List {
                ListHead(
                    title: list.name, second: list.isOwner ? nil : "By \(list.owner.username)", note: list.description,
                    tracks: tracks
                ) {
                    PlaylistCover(list, radius: 16)
                } actions: {
                    PlayButtons(tracks: tracks, context: context)
                    DownloadButton(source: OfflineSource(list))
                    if !list.isOwner { follow(list) }
                }
                .plainRow()
                if entries.count > 1 {
                    // Alone in a row it would be as wide as the row, but answer only on its text.
                    HStack {
                        SortMenu(sort: $sort, keys: _sort.keys)
                        Spacer(minLength: 0)
                    }
                    .plainRow()
                }
                ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                    TrackRow(track: entry.track, remove: entry.canRemove ? { remove([entry.track.id]) } : nil) {
                        account.sync.playContext(tracks, at: index, context: context)
                    }
                    .plainRow()
                    .deleteDisabled(!entry.canRemove)
                    .moveDisabled(!list.canReorder || sort.key != .custom)
                }
                .onMove { from, to in move(entries.map(\.track.id), from, to) }
                .onDelete { offsets in remove(offsets.map { entries[$0].track.id }) }
                if entries.isEmpty {
                    ContentUnavailableView(
                        "No tracks yet", systemImage: "music.note.list",
                        description: Text("Add tracks from their menu."))
                    .plainRow()
                }
            }
            .listStyle(.plain)
            .toolbar {
                if list.canReorder { EditButton() }
                Menu("More", systemImage: "ellipsis") {
                    if list.isOwner { Button("Edit details", systemImage: "pencil") { edits = true } }
                    Group {
                        Button("Fork playlist", systemImage: "arrow.triangle.branch") { forks = true }
                        Button("Merge playlists", systemImage: "arrow.triangle.merge") { merges = true }
                    }
                    .disabled(!account.connectivity.online)
                    if list.isOwner {
                        Divider()
                        Button("Delete playlist", systemImage: "trash", role: .destructive) { deletes = true }
                    }
                }
                .accessibilityIdentifier("playlist-menu")
            }
            .sheet(isPresented: $edits) { PlaylistForm(list: list) }
            .sheet(isPresented: $forks) { ForkPlaylist(list: list, done: open) }
            .sheet(isPresented: $merges) { MergePlaylists(list: list, done: open) }
            .confirmationDialog("Delete “\(list.name)”?", isPresented: $deletes, titleVisibility: .visible) {
                Button("Delete playlist", role: .destructive) { delete() }
            } message: {
                Text("The tracks stay in the library.")
            }
            .onChange(of: list) { (order, removed) = (nil, []) }
        }
        .page()
        .navigationBarTitleDisplayMode(.inline)
    }

    private func open(_ result: Playlist) {
        if result.id != account.changes.real(id) { navigator.open(.playlist(result.id)) }
    }

    private func shown(_ list: PlaylistDetail) -> [PlaylistEntry] {
        let entries = sort.sorted(list.entries.filter { !removed.contains($0.track.id) })
        guard sort.key == .custom, let order else { return entries }
        let place = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1, $0) })
        return entries.sorted { (place[$0.id] ?? .max) < (place[$1.id] ?? .max) }
    }

    private func follow(_ list: PlaylistDetail) -> some View {
        Button {
            account.attempt {
                try await account.api.run(list.followed ? "DELETE" : "PUT", "/api/playlists/\(id)/follow")
                account.live.bump(["playlists"])
            }
        } label: {
            Image(systemName: list.followed ? "bookmark.fill" : "bookmark")
        }
        .buttonStyle(QuietButtonStyle(active: list.followed))
        .accessibilityLabel(list.followed ? "Unfollow" : "Follow")
    }

    private func remove(_ ids: [Int]) {
        removed.formUnion(ids)
        account.attempt {
            for track in ids { try await account.changes.remove(track, from: id) }
            account.live.bump(["playlists"])
        } undo: { removed.subtract(ids) }
    }

    private func move(_ ids: [Int], _ from: IndexSet, _ to: Int) {
        var ids = ids
        ids.move(fromOffsets: from, toOffset: to)
        order = ids
        account.attempt { [ids] in
            try await account.changes.order(id, ids)
            account.live.bump(["playlists"])
        } undo: { order = nil }
    }

    private func delete() {
        account.attempt {
            try await account.changes.delete(id)
            account.live.bump(["playlists"])
            dismiss()
        }
    }
}

/// Makes a playlist or changes its details.
struct PlaylistForm: View {
    private let list: PlaylistDetail?
    private let created: (Playlist) -> Void
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var name: String
    @State private var note: String
    @State private var visibility: String
    @State private var error: String?
    @State private var busy = false

    init(list: PlaylistDetail? = nil, created: @escaping (Playlist) -> Void = { _ in }) {
        self.list = list
        self.created = created
        _name = State(initialValue: list?.name ?? "")
        _note = State(initialValue: list?.description ?? "")
        _visibility = State(initialValue: list?.visibility ?? "private")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name).accessibilityIdentifier("playlist-name")
                    TextField("Description", text: $note, axis: .vertical)
                }
                .listRowBackground(palette(.raised))
                Section {
                    Picker("Visible to", selection: $visibility) {
                        Text("Only me").tag("private")
                        Text("Everyone").tag("shared")
                        Text("Everyone can add").tag("collaborative")
                    }
                }
                .listRowBackground(palette(.raised))
                if let error { Text(error).foregroundStyle(palette(.danger)).listRowBackground(Color.clear) }
            }
            .page()
            .navigationTitle(list == nil ? "New playlist" : "Edit details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save)
                        .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func save() {
        busy = true
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        Task {
            do {
                if let list {
                    try await account.changes.edit(list.id, name: trimmed, description: note, visibility: visibility)
                    account.live.bump(["playlists"])
                    dismiss()
                } else {
                    let made = try await account.changes.create(name: trimmed, description: note, visibility: visibility)
                    account.live.bump(["playlists"])
                    dismiss()
                    created(made)
                }
            } catch {
                self.error = errorText(error)
                busy = false
            }
        }
    }
}
