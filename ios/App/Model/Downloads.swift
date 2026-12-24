/// Offline music: playlists, albums, single tracks and liked songs, kept in sync. iOS downloads them, also while the app is closed.
import HomejamCore
import Foundation
import Observation

@MainActor @Observable
final class Downloads: NSObject {
    /// Set when iOS starts the app for finished downloads.
    static var finishedInBackground: (() -> Void)?

    private(set) var plan: OfflinePlan
    /// Bytes per YouTube id of everything that is on the device.
    private(set) var stored: [String: Int] = [:]
    private(set) var failed: Set<String> = []

    @ObservationIgnored private let api: API
    @ObservationIgnored private var session: URLSession!
    @ObservationIgnored private var refreshing = false
    @ObservationIgnored private var refreshAgain = false
    @ObservationIgnored private var refreshTask: Task<Void, Never>?
    /// The offline mode is on.
    private(set) var paused: Bool
    /// Not over mobile data, nor over the hotspot of another phone.
    private(set) var wifiOnly = UserDefaults.standard.object(forKey: "wifiOnly") as? Bool ?? true
    /// `Account` watches the network.
    var hasWifi = true

    nonisolated private static let audio = Files.folder("audio")
    nonisolated private static let covers = Files.folder("covers")
    nonisolated private static let planFile = Files.root.appending(path: "downloads.json")

    init(api: API, userId: Int, paused: Bool) {
        self.api = api
        self.paused = paused
        let saved = (try? Data(contentsOf: Self.planFile)).flatMap { try? Json.decode(OfflinePlan.self, from: $0) }
        plan = saved?.userId == userId ? saved! : OfflinePlan(userId: userId)
        super.init()
        let configuration = URLSessionConfiguration.background(withIdentifier: "app.homejam.downloads")
        configuration.httpMaximumConnectionsPerHost = 2
        configuration.httpShouldSetCookies = false
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        readFolder()
        // Downloads belong to a user of one server; another one starts empty. Needs the folder, to delete what is in it.
        if saved?.userId != userId { clear() }
    }

    var waitsForWifi: Bool { wifiOnly && !hasWifi && !paused }
    var usedBytes: Int { stored.values.reduce(0, +) }
    var missing: Int { plan.missing(stored: Set(stored.keys)).count }

    func audioFile(_ youtubeId: String) -> URL? {
        stored[youtubeId] == nil ? nil : Self.audio.appending(path: "\(youtubeId).m4a")
    }

    func coverFile(_ youtubeId: String) -> URL? {
        stored[youtubeId] == nil ? nil : Self.covers.appending(path: "\(youtubeId).jpg")
    }

    /// How much of a downloaded list is there, or nil when it is not downloaded.
    func progress(_ id: String) -> (done: Int, total: Int)? {
        guard let source = plan.sources.first(where: { $0.id == id }) else { return nil }
        let wanted = source.tracks.filter(\.isReady)
        return (wanted.filter { stored[$0.youtubeId] != nil }.count, wanted.count)
    }

    func set(_ source: OfflineSource, on: Bool) {
        if on { plan.set(source) } else { plan.remove(source.id) }
        failed = []
        savePlan()
        reconcile()
    }

    func clear() {
        plan.sources = []
        savePlan()
        reconcile()
    }

    /// The file cannot be played: load it again.
    func markBroken(_ youtubeId: String) {
        try? FileManager.default.removeItem(at: Self.audio.appending(path: "\(youtubeId).m4a"))
        stored[youtubeId] = nil
        reconcile()
    }

    func setWifiOnly(_ on: Bool) {
        wifiOnly = on
        UserDefaults.standard.set(on, forKey: "wifiOnly")
        reconcile()
    }

    func setPaused(_ on: Bool) {
        paused = on
        reconcile()
    }

    /// An import changes the library with every song.
    func refreshSoon() {
        guard refreshTask == nil else { return }
        refreshTask = Task {
            try? await Task.sleep(for: .seconds(30))
            refreshTask = nil
            refresh()
        }
    }

    /// Gets the current tracks of every downloaded list.
    func refresh() {
        guard !paused, !plan.sources.isEmpty else { return }
        if refreshing {
            refreshAgain = true
            return
        }
        refreshing = true
        Task {
            repeat {
                refreshAgain = false
                for source in plan.sources { await refresh(source) }
            } while refreshAgain
            refreshing = false
            failed = []
            savePlan()
            reconcile()
        }
    }

    private func refresh(_ source: OfflineSource) async {
        do {
            let new = try await source.refreshed(from: api)
            // Removed by the user meanwhile.
            guard plan.contains(source.id) else { return }
            if source.isSingle && new.tracks.isEmpty { plan.remove(source.id) } else { plan.set(new) }
        } catch let error as APIError where error.status == 403 || error.status == 404 {
            plan.remove(source.id)
        } catch {}  // Not reachable: the list stays as it is.
    }

    private func savePlan() {
        try? Json.encode(plan).write(to: Self.planFile, options: .atomic)
    }

    private func readFolder() {
        let files = try? FileManager.default.contentsOfDirectory(at: Self.audio, includingPropertiesForKeys: [.fileSizeKey])
        stored = Dictionary(
            uniqueKeysWithValues: (files ?? []).map {
                ($0.deletingPathExtension().lastPathComponent, (try? $0.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0)
            })
    }

    /// Deletes what no list wants any more and asks iOS for what is missing.
    private func reconcile() {
        for id in plan.unwanted(stored: Set(stored.keys)) {
            try? FileManager.default.removeItem(at: Self.audio.appending(path: "\(id).m4a"))
            try? FileManager.default.removeItem(at: Self.covers.appending(path: "\(id).jpg"))
            stored[id] = nil
        }
        Task {
            let wanted = Dictionary(plan.wanted.map { ($0.youtubeId, $0) }, uniquingKeysWith: { first, _ in first })
            var running: Set<String> = []
            for task in await session.allTasks {
                let name = task.taskDescription ?? ""
                let isWanted = wanted[String(name.drop { $0 != ":" }.dropFirst())] != nil
                // A request keeps the networks it was made for.
                let fits = task.originalRequest?.allowsExpensiveNetworkAccess == !wifiOnly
                if paused || !isWanted || !fits { task.cancel() } else { running.insert(name) }
            }
            guard !paused else { return }
            for track in plan.missing(stored: Set(stored.keys)) where !failed.contains(track.youtubeId) {
                if track.hasCover {
                    load("cover:\(track.youtubeId)", MediaPath.cover(track.youtubeId, large: true), running)
                }
                load("audio:\(track.youtubeId)", MediaPath.stream(track), running)
            }
        }
    }

    private func load(_ name: String, _ path: String, _ running: Set<String>) {
        guard !running.contains(name) else { return }
        var request = URLRequest(url: api.url(path))
        for (header, value) in api.headers { request.setValue(value, forHTTPHeaderField: header) }
        request.allowsExpensiveNetworkAccess = !wifiOnly
        let task = session.downloadTask(with: request)
        task.taskDescription = name
        task.resume()
    }

    private func finished(_ youtubeId: String, bytes: Int?) {
        if let bytes { stored[youtubeId] = bytes } else { failed.insert(youtubeId) }
    }
}

extension Downloads: URLSessionDownloadDelegate {
    nonisolated func urlSession(
        _ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL
    ) {
        let parts = (downloadTask.taskDescription ?? "").split(separator: ":", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return }
        let (kind, id) = (parts[0], parts[1])
        var bytes: Int?
        if (downloadTask.response as? HTTPURLResponse)?.statusCode == 200 {
            // The file is gone when this function returns.
            let target = kind == "audio" ? Self.audio.appending(path: "\(id).m4a") : Self.covers.appending(path: "\(id).jpg")
            try? FileManager.default.removeItem(at: target)
            if (try? FileManager.default.moveItem(at: location, to: target)) != nil {
                bytes = (try? target.resourceValues(forKeys: [.fileSizeKey]))?.fileSize
            }
        }
        guard kind == "audio" else { return }
        Task { @MainActor [bytes] in self.finished(id, bytes: bytes) }
    }

    nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        Task { @MainActor in
            Self.finishedInBackground?()
            Self.finishedInBackground = nil
        }
    }
}
