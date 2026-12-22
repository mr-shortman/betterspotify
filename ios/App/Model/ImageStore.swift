/// Covers. They need the login, so `AsyncImage` cannot load them.
import BetterspotifyCore
import CryptoKit
import UIKit

@MainActor
final class ImageStore {
    private let api: API
    private let downloads: Downloads
    private let memory = NSCache<NSString, UIImage>()
    private var running: [String: Task<UIImage?, Never>] = [:]
    private let folder: URL

    init(api: API, downloads: Downloads) {
        self.api = api
        self.downloads = downloads
        memory.totalCostLimit = 80_000_000
        folder = URL.cachesDirectory.appending(path: "covers")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    /// Only what is in memory, for a view that appears again.
    func ready(_ path: String) -> UIImage? { memory.object(forKey: path as NSString) }

    func cover(_ youtubeId: String, large: Bool) async -> UIImage? {
        await image(MediaPath.cover(youtubeId, large: large), local: downloads.coverFile(youtubeId))
    }

    func image(_ path: String, local: URL? = nil) async -> UIImage? {
        if let image = ready(path) { return image }
        if let task = running[path] { return await task.value }
        let name = SHA256.hash(data: Data(path.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        let file = folder.appending(path: name)
        let task = Task.detached(priority: .userInitiated) { [api] () -> UIImage? in
            for stored in [file, local].compactMap({ $0 }) {
                if let image = UIImage(contentsOfFile: stored.path)?.preparingForDisplay() { return image }
            }
            guard let data = try? await api.send("GET", path), let image = UIImage(data: data) else { return nil }
            try? data.write(to: file, options: .atomic)
            return image.preparingForDisplay()
        }
        running[path] = task
        let image = await task.value
        running[path] = nil
        if let image {
            memory.setObject(image, forKey: path as NSString, cost: Int(image.size.width * image.size.height * 4))
        }
        return image
    }

    func clear() {
        memory.removeAllObjects()
        try? FileManager.default.removeItem(at: folder)
    }
}
