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
    /// The folder the songs lie in, nil for the storage of the app.
    private(set) var folder: String?
    /// False when the folder was deleted, or is on a drive that is not connected.
    private(set) var reachable = true
    private(set) var moving = false
    /// The new folder has no room for all songs.
    private(set) var full = false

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

    @ObservationIgnored private var moveAgain = false
    @ObservationIgnored nonisolated private let songs: SongFolders
    nonisolated private static let covers = Files.folder("covers")
    nonisolated private static let planFile = Files.root.appending(path: "downloads.json")

    init(api: API, userId: Int, paused: Bool) {
        self.api = api
        self.paused = paused
        songs = FolderChoice.shared.songs
        let saved = (try? Data(contentsOf: Self.planFile)).flatMap { try? Json.decode(OfflinePlan.self, from: $0) }
        plan = saved?.userId == userId ? saved! : OfflinePlan(userId: userId)
        super.init()
        let configuration = URLSessionConfiguration.background(withIdentifier: "app.homejam.downloads")
        configuration.httpMaximumConnectionsPerHost = 2
        configuration.httpShouldSetCookies = false
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        readFolder()
        // Downloads belong to a user of one server; another one starts empty. Needs the folder, to delete what is in it.
        if saved?.userId != userId { clear() } else { move() }
    }

    var waitsForWifi: Bool { wifiOnly && !hasWifi && !paused }
    var usedBytes: Int { stored.values.reduce(0, +) }
    var missing: Int { plan.missing(stored: Set(stored.keys)).count }

    func audioFile(_ youtubeId: String) -> URL? {
        stored[youtubeId] == nil ? nil : songs.file(youtubeId)
    }

    func coverFile(_ coverId: String) -> URL? {
        let file = Self.covers.appending(path: "\(coverId).jpg")
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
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
        songs.delete(youtubeId)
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
        folder = FolderChoice.shared.title
        reachable = songs.isReachable
        stored = songs.stored()
    }

    // MARK: Where the songs lie

    /// `url` comes from the picker of the system. False when it cannot be used.
    func use(folder url: URL) -> Bool {
        guard (try? FolderChoice.shared.use(url)) != nil else { return false }
        folderChanged()
        return true
    }

    func useApp() {
        FolderChoice.shared.useApp()
        folderChanged()
    }

    /// The settings are open: the drive may be back.
    func lookAgain() { reconcile() }

    private func folderChanged() {
        moveAgain = moving
        full = false
        readFolder()
        reconcile()
    }

    /// The drive was connected or removed.
    private func checkFolder() {
        if !songs.isReachable { FolderChoice.shared.apply() }
        if songs.isReachable != reachable { readFolder() }
    }

    /// Needs no network. What cannot be moved now is tried again next time.
    private func move() {
        guard !moving, songs.hasToMove else { return }
        moving = true
        Task {
            let left = await Task.detached { [songs] in try? songs.move() }.value
            FolderChoice.shared.forget(left ?? [])
            moving = false
            full = left == nil
            readFolder()
            guard moveAgain else { return }
            moveAgain = false
            move()
        }
    }

    /// Deletes what no list wants any more and asks iOS for what is missing.
    private func reconcile() {
        checkFolder()
        for id in plan.unwanted(stored: Set(stored.keys)) {
            songs.delete(id)
            stored[id] = nil
        }
        // Several tracks can show the same cover, and a track can get another one.
        let covers = Set(plan.wanted.compactMap(\.cover))
        for file in (try? FileManager.default.contentsOfDirectory(at: Self.covers, includingPropertiesForKeys: nil)) ?? []
        where !covers.contains(file.deletingPathExtension().lastPathComponent) {
            try? FileManager.default.removeItem(at: file)
        }
        move()
        Task {
            let wanted = Set(plan.wanted.map { "audio:\($0.youtubeId)" } + covers.map { "cover:\($0)" })
            var running: Set<String> = []
            for task in await session.allTasks {
                let name = task.taskDescription ?? ""
                // A request keeps the networks it was made for.
                let fits = task.originalRequest?.allowsExpensiveNetworkAccess == !wifiOnly
                if paused || !wanted.contains(name) || !fits { task.cancel() } else { running.insert(name) }
            }
            guard !paused, reachable else { return }
            for cover in covers where coverFile(cover) == nil {
                load("cover:\(cover)", MediaPath.cover(cover, large: true), running)
            }
            for track in plan.missing(stored: Set(stored.keys)) where !failed.contains(track.youtubeId) {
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
            if kind == "audio" {
                bytes = songs.save(location, as: id)
            } else {
                let target = Self.covers.appending(path: "\(id).jpg")
                try? FileManager.default.removeItem(at: target)
                try? FileManager.default.moveItem(at: location, to: target)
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
