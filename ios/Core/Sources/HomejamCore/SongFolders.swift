/// Where the downloaded songs lie as `{youtubeId}.m4a`: in the app, or in a folder the user chose. New songs go to the current
/// folder. Earlier ones stay readable until `move` has emptied them, so a move may stop at any time. The folder of the app is
/// always one of them: iOS finishes downloads while the phone is locked, when the chosen folder may be closed.
import Foundation

public final class SongFolders: @unchecked Sendable {
    /// Made inside of the folder the user picks, so everything in it is ours to delete.
    public static let name = "Homejam"

    public let app: URL
    private let lock = NSLock()
    private let moving = NSLock()
    /// Nil while the chosen folder cannot be found.
    private var current: URL?
    private var earlier: [URL] = []

    public init(app: URL) {
        self.app = app
        current = app
    }

    public func use(_ folder: URL?, earlier others: [URL]) {
        lock.withLock {
            current = folder
            earlier = others.filter { $0 != folder && $0 != app } + (folder == app ? [] : [app])
        }
    }

    private var all: [URL] { lock.withLock { (current.map { [$0] } ?? []) + earlier } }

    /// False when the chosen folder was deleted, or is on a drive that is not connected.
    public var isReachable: Bool {
        guard let folder = lock.withLock({ current }) else { return false }
        return Self.exists(folder)
    }

    private static func exists(_ folder: URL) -> Bool {
        (try? folder.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
    }

    /// A folder of our own in what the user picked: another device or an earlier installation may use the one that is there.
    public static func create(in picked: URL) throws -> URL {
        var number = 1
        while true {
            let folder = picked.appending(path: number == 1 ? name : "\(name) \(number)", directoryHint: .isDirectory)
            if !FileManager.default.fileExists(atPath: folder.path) {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
                return folder
            }
            number += 1
        }
    }

    // MARK: Songs

    private static func file(_ youtubeId: String, in folder: URL) -> URL { folder.appending(path: "\(youtubeId).m4a") }

    private static func songs(in folder: URL) -> [String: Int] {
        var keys: Set<URLResourceKey> = [.fileSizeKey]
        #if canImport(Darwin)
            keys.insert(.ubiquitousItemDownloadingStatusKey)
        #endif
        // A new URL, because an old one remembers what it was asked before.
        let folder = URL(filePath: folder.path, directoryHint: .isDirectory)
        let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))
        var songs: [String: Int] = [:]
        for file in files ?? [] where file.pathExtension == "m4a" {
            let id = file.deletingPathExtension().lastPathComponent
            guard id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { continue }
            let values = try? file.resourceValues(forKeys: keys)
            #if canImport(Darwin)
                // iCloud Drive took the content back to the cloud: useless without a connection.
                if values?.ubiquitousItemDownloadingStatus == .notDownloaded { continue }
            #endif
            songs[id] = values?.fileSize ?? 0
        }
        return songs
    }

    /// Bytes per YouTube id of everything that can be played now.
    public func stored() -> [String: Int] {
        all.reduce(into: [:]) { songs, folder in songs.merge(Self.songs(in: folder)) { first, _ in first } }
    }

    public func file(_ youtubeId: String) -> URL? {
        all.map { Self.file(youtubeId, in: $0) }.first { FileManager.default.fileExists(atPath: $0.path) }
    }

    /// Takes over a finished download and says how large it is.
    public func save(_ download: URL, as youtubeId: String) -> Int? {
        let target = lock.withLock { current }
        for folder in [target, app].compactMap({ $0 }) where Self.exists(folder) {
            if (try? Self.copy(download, as: youtubeId, to: folder)) != nil {
                return (try? FileManager.default.attributesOfItem(atPath: Self.file(youtubeId, in: folder).path))?[.size] as? Int
            }
        }
        return nil
    }

    /// Next to its place first, so whatever has its final name is complete.
    private static func copy(_ source: URL, as youtubeId: String, to folder: URL) throws {
        let files = FileManager.default
        let part = folder.appending(path: "\(youtubeId).part")
        let target = file(youtubeId, in: folder)
        try? files.removeItem(at: part)
        do {
            try files.copyItem(at: source, to: part)
            try? files.removeItem(at: target)
            try files.moveItem(at: part, to: target)
        } catch {
            try? files.removeItem(at: part)
            throw error
        }
    }

    public func delete(_ youtubeId: String) {
        for folder in all { try? FileManager.default.removeItem(at: Self.file(youtubeId, in: folder)) }
    }

    // MARK: Moving

    public var hasToMove: Bool {
        let others = lock.withLock { earlier }
        return isReachable && others.contains { $0 != app || !Self.songs(in: $0).isEmpty }
    }

    /// Brings the songs of earlier folders into the current one and says which folders are not needed any more. Throws only when
    /// there is no room left; everything else is tried again next time.
    public func move() throws -> [URL] {
        try moving.withLock {
            let (target, others) = lock.withLock { (current, earlier) }
            guard let target, Self.exists(target) else { return [] }
            var here = Set(Self.songs(in: target).keys)
            var left: [URL] = []
            for folder in others where Self.exists(folder) {
                var complete = true
                for id in Self.songs(in: folder).keys.sorted() {
                    // Chosen again meanwhile.
                    guard lock.withLock({ current }) == target else { return left }
                    let song = Self.file(id, in: folder)
                    do {
                        if !here.contains(id) { try Self.copy(song, as: id, to: target) }
                        here.insert(id)
                        try FileManager.default.removeItem(at: song)
                    } catch {
                        if Self.isFull(error) { throw error }
                        // Removed by the user meanwhile: nothing is lost.
                        if FileManager.default.fileExists(atPath: song.path) { complete = false }
                    }
                }
                guard complete, folder != app else { continue }
                Self.removeIfEmpty(folder)
                left.append(folder)
            }
            lock.withLock { if current == target { earlier.removeAll(where: left.contains) } }
            return left
        }
    }

    private static func removeIfEmpty(_ folder: URL) {
        let files = FileManager.default
        if (try? files.contentsOfDirectory(atPath: folder.path))?.isEmpty == true { try? files.removeItem(at: folder) }
    }

    private static func isFull(_ error: Error) -> Bool {
        let error = error as NSError
        if error.domain == NSCocoaErrorDomain && error.code == CocoaError.fileWriteOutOfSpace.rawValue { return true }
        if error.domain == NSPOSIXErrorDomain && error.code == Int(ENOSPC) { return true }
        return (error.userInfo[NSUnderlyingErrorKey] as? Error).map(isFull) ?? false
    }
}
