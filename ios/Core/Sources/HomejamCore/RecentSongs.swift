/// Songs that were loaded for playing stay on the device, so hearing them again needs no data. The ones not heard for the
/// longest time go first. Not a download: the offline mode does not use them.
import Foundation

@MainActor
public final class RecentSongs {
    private let folder: URL
    private let maxBytes: Int
    /// Loads the whole song into a file that may be moved away.
    private let load: @Sendable (Track) async throws -> URL
    private var loading: (id: String, task: Task<Void, Never>)?
    /// Could not be loaded; the player has to try the stream.
    private var failed: String?

    public init(folder: URL, maxBytes: Int = 1 << 30, load: @escaping @Sendable (Track) async throws -> URL) {
        self.folder = folder
        self.maxBytes = maxBytes
        self.load = load
    }

    private func path(_ youtubeId: String) -> URL { folder.appendingPathComponent(escaped(youtubeId) + ".m4a") }

    /// The song, if it is here. It counts as heard now.
    public func file(_ youtubeId: String) -> URL? {
        let file = path(youtubeId)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: file.path)
        return file
    }

    /// Loads one song at a time, a new one replaces it. True while the song is on its way.
    public func fetch(_ track: Track) -> Bool {
        let id = track.youtubeId
        if loading?.id == id { return true }
        if failed == id { return false }
        cancel()
        let task = Task { [weak self, load] in
            let loaded = try? await load(track)
            guard let self, !Task.isCancelled else {
                if let loaded { try? FileManager.default.removeItem(at: loaded) }
                return
            }
            self.loading = nil
            if loaded.map({ self.keep($0, as: id) }) != true { self.failed = id }
        }
        loading = (id, task)
        return true
    }

    /// What was loading is not needed any more, or comes as a stream now.
    public func cancel() {
        loading?.task.cancel()
        loading = nil
        failed = nil
    }

    private func keep(_ loaded: URL, as youtubeId: String) -> Bool {
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? FileManager.default.removeItem(at: path(youtubeId))
            try FileManager.default.moveItem(at: loaded, to: path(youtubeId))
        } catch {
            try? FileManager.default.removeItem(at: loaded)
            return false
        }
        _ = file(youtubeId)
        makeRoom()
        return true
    }

    private func makeRoom() {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []
        var used = 0
        let songs = files.map { file in
            let values = try? file.resourceValues(forKeys: keys)
            return (file: file, bytes: values?.fileSize ?? 0, heard: values?.contentModificationDate ?? .distantPast)
        }
        // The newest one always stays: it is about to be played.
        for (index, song) in songs.sorted(by: { $0.heard > $1.heard }).enumerated() {
            used += song.bytes
            if index > 0 && used > maxBytes { try? FileManager.default.removeItem(at: song.file) }
        }
    }

    /// The file cannot be played. False when it was not here.
    public func remove(_ youtubeId: String) -> Bool {
        (try? FileManager.default.removeItem(at: path(youtubeId))) != nil
    }

    /// Private songs may be among them, so nothing stays for the next user.
    public func clear() {
        cancel()
        try? FileManager.default.removeItem(at: folder)
    }
}
