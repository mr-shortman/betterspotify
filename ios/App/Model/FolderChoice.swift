/// The folder the user chose for downloads. iOS opens it only through a bookmark, and only as long as the app says that it uses it.
import HomejamCore
import Foundation

@MainActor
final class FolderChoice {
    static let shared = FolderChoice()

    private struct Folder: Codable {
        /// Of what the user picked; ours lies in it.
        var bookmark: Data
        var name: String
        var title: String
    }

    private struct Saved: Codable {
        var usesApp = true
        /// The current one first, unless the app itself is used. The others still have songs in them.
        var folders: [Folder] = []
    }

    private static let key = "downloadFolders"
    let songs = SongFolders(app: Files.folder("audio"))
    private var saved: Saved
    /// What is open, by bookmark; it stays open until nothing lies in it any more.
    private var picked: [Data: URL] = [:]

    private init() {
        saved = UserDefaults.standard.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Saved.self, from: $0) } ?? Saved()
        apply()
    }

    /// Nil for the storage of the app.
    var title: String? { saved.usesApp ? nil : saved.folders.first?.title }

    /// Looks for the folders again: a drive may be back.
    func apply() {
        let chosen = saved.usesApp ? nil : saved.folders.first
        let others = saved.usesApp ? saved.folders[...] : saved.folders.dropFirst()
        songs.use(saved.usesApp ? songs.app : chosen.flatMap { url($0) }, earlier: others.compactMap { url($0) })
    }

    private func url(_ folder: Folder) -> URL? {
        guard let parent = picked[folder.bookmark] ?? open(folder.bookmark) else { return nil }
        return parent.appending(path: folder.name, directoryHint: .isDirectory)
    }

    private func open(_ bookmark: Data) -> URL? {
        var isStale = false
        guard let url = try? URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &isStale) else { return nil }
        _ = url.startAccessingSecurityScopedResource()
        var bookmark = bookmark
        if isStale, let fresh = try? url.bookmarkData() {
            for index in saved.folders.indices where saved.folders[index].bookmark == bookmark { saved.folders[index].bookmark = fresh }
            bookmark = fresh
            save()
        }
        picked[bookmark] = url
        return url
    }

    /// `url` comes from the picker of the system.
    func use(_ url: URL) throws {
        // Picked before, for example to go back to it.
        let known = saved.folders.firstIndex {
            picked[$0.bookmark]?.standardizedFileURL.path == url.standardizedFileURL.path
        }
        var folder: Folder
        if let known, let own = self.url(saved.folders[known]), FileManager.default.fileExists(atPath: own.path) {
            folder = saved.folders[known]
        } else {
            _ = url.startAccessingSecurityScopedResource()
            do {
                let own = try SongFolders.create(in: url)
                let name = (try? url.resourceValues(forKeys: [.localizedNameKey]))?.localizedName ?? url.lastPathComponent
                folder = Folder(
                    bookmark: try url.bookmarkData(), name: own.lastPathComponent, title: "\(name)/\(own.lastPathComponent)")
                picked[folder.bookmark] = url
            } catch {
                url.stopAccessingSecurityScopedResource()
                throw error
            }
        }
        if let known { saved.folders.remove(at: known) }
        saved.folders.insert(folder, at: 0)
        saved.usesApp = false
        save()
        apply()
    }

    func useApp() {
        saved.usesApp = true
        save()
        apply()
    }

    /// Nothing of ours lies in them any more.
    func forget(_ folders: [URL]) {
        guard !folders.isEmpty else { return }
        for folder in saved.folders {
            guard let own = url(folder), folders.contains(own) else { continue }
            saved.folders.removeAll { $0.bookmark == folder.bookmark && $0.name == folder.name }
            if !saved.folders.contains(where: { $0.bookmark == folder.bookmark }) {
                picked.removeValue(forKey: folder.bookmark)?.stopAccessingSecurityScopedResource()
            }
        }
        save()
    }

    private func save() {
        UserDefaults.standard.set(try? JSONEncoder().encode(saved), forKey: Self.key)
    }
}
