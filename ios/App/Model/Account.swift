/// Everything that belongs to the logged-in user: player, live data, downloads.
import AVFoundation
import HomejamCore
import Network
import Observation
import SwiftUI
import UIKit

@MainActor @Observable
final class Account {
    private(set) var me: Me
    let server: URL
    let api: API
    let player = PlayerModel()
    let sync: PlayerSync
    let connectivity: Connectivity
    let live = LiveData()
    let answers: AnswerCache
    let images: ImageStore
    @ObservationIgnored let recent: RecentSongs
    let downloads: Downloads
    let party: PartySync
    private let plays: PlayOutbox
    /// Likes and changes of playlists, also those that wait for a connection.
    let changes: ChangeOutbox
    @ObservationIgnored private var sendsChanges: Task<Void, Never>?
    /// The switch is on its way: saying goodbye to the server takes a moment.
    private(set) var goesOffline = false
    /// Newer than what the loaded lists say.
    private var likes: [Int: Bool] = [:]
    var toast: Toast?

    @ObservationIgnored private var stream: ServerStream!
    @ObservationIgnored private var engine: AudioEngine!
    @ObservationIgnored private(set) var speaker: PartySound!
    @ObservationIgnored private var versions = KnownVersions()
    @ObservationIgnored private let network = NWPathMonitor()
    @ObservationIgnored private var inFront = false
    @ObservationIgnored private var sleeping: Task<Void, Never>?
    @ObservationIgnored private var farewell: Task<Void, Never>?
    @ObservationIgnored private var login: SavedLogin
    @ObservationIgnored private let onLoggedOut: @MainActor () -> Void

    init(login: SavedLogin, onLoggedOut: @escaping @MainActor () -> Void) {
        self.login = login
        self.onLoggedOut = onLoggedOut
        me = login.user
        server = login.server
        let offlineMode = UserDefaults.standard.bool(forKey: Account.offlineModeKey)
        let api = API(
            server: login.server, token: login.token, clientId: randomId(), gate: NetworkGate(closed: offlineMode))
        self.api = api
        let connectivity = Connectivity(api: api, offlineMode: offlineMode)
        self.connectivity = connectivity
        answers = AnswerCache()
        let playFile = PlayFile(userId: login.user.id)
        plays = PlayOutbox(transport: api, waiting: playFile.read(), save: playFile.write)
        let changeFile = ChangeFile(userId: login.user.id)
        changes = ChangeOutbox(
            transport: api, me: UserRef(id: login.user.id, username: login.user.username), stored: changeFile.read(),
            isOnline: { connectivity.online }, save: changeFile.write)
        let downloads = Downloads(api: api, userId: login.user.id, paused: offlineMode)
        self.downloads = downloads
        images = ImageStore(api: api, downloads: downloads)
        recent = RecentSongs(folder: .cachesDirectory.appending(path: "songs")) { try await api.song($0) }
        let store = SessionFile(userId: login.user.id)
        sync = PlayerSync(
            model: player, transport: api, clientId: api.clientId, deviceId: Self.deviceId, connectivity: connectivity,
            local: store.read(), isDownloaded: { downloads.stored[$0.youtubeId] != nil }, save: store.write)

        party = PartySync(model: player, session: sync, transport: api, clientId: api.clientId)

        let sound = SoundSession()
        engine = AudioEngine(account: self, sound: sound)
        speaker = PartySound(account: self, sound: sound)
        changes.onWaiting = { [weak self] in self?.sendChanges() }
        changes.onSent = { [weak self] in self?.changesSent(refused: $0) }
        party.onTimeline = { [weak self] in self?.speaker.set($0) }
        party.onMessage = { [weak self] in self?.toast = Toast(text: partyText($0)) }
        stream = ServerStream(
            api: api, path: { [weak self] in self?.streamPath ?? "" },
            handlers: .init(
                onEvent: { [weak self] in self?.receive($0) },
                isCurrent: { [weak self] in
                    guard let self else { return true }
                    return self.versions.isCurrent($0) && self.sync.isCurrent($0) && self.party.isCurrent($0)
                },
                onLoggedOut: { [weak self] in self?.onLoggedOut() },
                onTrouble: { [weak self] in
                    guard let self else { return }
                    Task { await self.connectivity.check() }
                }))
        connectivity.onChange { [weak self] online in
            guard let self, online else { return }
            self.stream.wake()
            self.live.bump(LiveData.all)
            self.engine.connectionIsBack()
            self.downloads.refresh()
            self.sendChanges()
            Task { await self.plays.sendWaiting() }
        }
        player.onChange { [weak self] in self?.playerChanged() }
        network.pathUpdateHandler = { [weak self] path in
            let isWifi = path.status == .satisfied && !path.isExpensive
            Task { @MainActor in
                self?.downloads.hasWifi = isWifi
                self?.stream.wake(newNetwork: true)
            }
        }
        network.start(queue: .main)
        farewell = sayGoodbye()
        sync.start(streamed: true)
        sendChanges()
        Task { await plays.sendWaiting() }
    }

    func close() {
        sendsChanges?.cancel()
        network.cancel()
        stream.stop()
        party.stop()
        speaker.stop()
        engine.stop()
        sync.stop()
        connectivity.stop()
        answers.clear()
        images.clear()
        recent.clear()
    }

    var colorScheme: ColorScheme? {
        switch me.theme {
        case "dark": .dark
        case "light": .light
        default: nil
        }
    }

    // MARK: Offline mode

    static let offlineModeKey = "offlineMode"

    /// The switch belongs to this device: it uses no network and plays its downloads.
    func setOfflineMode(_ on: Bool) {
        guard on != connectivity.offlineMode, !goesOffline else { return }
        guard on else {
            UserDefaults.standard.set(false, forKey: Self.offlineModeKey)
            api.gate.isClosed = false
            downloads.setPaused(false)
            connectivity.setOfflineMode(false)
            if inFront || playsHere { stream.start() }
            return
        }
        goesOffline = true
        Task {
            if connectivity.online {
                // Without an answer the switch must not hang.
                let goodbye = Task {
                    if party.party != nil { try? await party.leave() }
                    await sync.part()
                }
                let timeout = Task {
                    try? await Task.sleep(for: .seconds(2))
                    goodbye.cancel()
                }
                await goodbye.value
                timeout.cancel()
            }
            UserDefaults.standard.set(true, forKey: Self.offlineModeKey)
            api.gate.isClosed = true
            stream.stop()
            party.stop()
            connectivity.setOfflineMode(true)
            downloads.setPaused(true)
            engine.networkIsForbidden()
            goesOffline = false
        }
    }

    /// Whether the player may load the track: in the offline mode only from this device.
    func mayPlay(_ track: Track) -> Bool {
        !connectivity.offlineMode || downloads.stored[track.youtubeId] != nil
    }

    func count(_ play: Play) {
        let source = player.current?.id == play.trackId ? player.source : nil
        Task { await plays.send(play, from: source) }
    }

    /// The answer of this device to a request that cannot reach the server.
    func offlineAnswer(_ path: String) -> Data? {
        OfflineLibrary(plan: downloads.plan, stored: Set(downloads.stored.keys)).answer(path, last: answers[path])
    }

    /// What a page shows for an answer: it contains what the user changed and the server does not know yet.
    func shown<T: Decodable>(_ path: String, _ answer: Data?) throws -> T {
        guard let complete = changes.complete(path, answer) else { throw APIError(status: 404, code: "playlist_not_found") }
        return try Json.decode(T.self, from: complete)
    }

    /// A page of a list, from this device when there is no connection.
    func load<T: Decodable>(_ path: String) async throws -> T {
        if !connectivity.online, let answer = offlineAnswer(path) { return try shown(path, answer) }
        return try shown(path, try await api.send("GET", path))
    }

    // MARK: Changes without a connection

    /// Until everything has arrived, or there is no connection.
    private func sendChanges() {
        guard sendsChanges == nil else { return }
        sendsChanges = Task {
            while changes.isWaiting && connectivity.online && !Task.isCancelled {
                await changes.sendWaiting()
                if !changes.isWaiting { break }
                await connectivity.check()
                try? await Task.sleep(for: .seconds(30))
            }
            sendsChanges = nil
        }
    }

    private func changesSent(refused: Int) {
        if refused > 0 {
            toast = Toast(text: String(localized: "Changes from the time without a connection that were not possible any more: \(refused)"))
        }
        live.bump(LiveData.all)
        // Now the server knows what the downloaded lists contain.
        downloads.refresh()
    }

    // MARK: Device

    static let defaultDeviceName = UIDevice.current.name

    var deviceName: String = UserDefaults.standard.string(forKey: "deviceName") ?? Account.defaultDeviceName {
        didSet { UserDefaults.standard.set(deviceName, forKey: "deviceName") }
    }

    /// The name is sent when the stream opens.
    func deviceNameChanged() {
        guard stream.running else { return }
        stream.stop()
        stream.start()
    }

    static let deviceId: String = {
        if let id = UserDefaults.standard.string(forKey: "deviceId") { return id }
        let id = randomId()
        UserDefaults.standard.set(id, forKey: "deviceId")
        return id
    }()

    private var streamPath: String {
        let trimmed = deviceName.trimmingCharacters(in: .whitespaces)
        let name = String((trimmed.isEmpty ? Self.defaultDeviceName : trimmed).prefix(50))
        let type = UIDevice.current.userInterfaceIdiom == .pad ? "tablet" : "phone"
        return "/api/events?client_id=\(api.clientId)&device_id=\(Self.deviceId)&name=\(escaped(name))&type=\(type)&party=true"
    }

    /// When the app was closed by force, the server still waits for that process and would send it what is tapped here.
    private func sayGoodbye() -> Task<Void, Never>? {
        let last = UserDefaults.standard.string(forKey: "clientId")
        UserDefaults.standard.set(api.clientId, forKey: "clientId")
        guard let last else { return nil }
        struct Body: Encodable { var clientId: String }
        return Task { [api] in try? await api.run("POST", "/api/player/leave", Body(clientId: last)) }
    }

    // MARK: In front and in the background

    func appeared() {
        inFront = true
        let goodnight = sleeping
        sleeping?.cancel()
        sleeping = nil
        if stream.running {
            stream.wake()
        } else {
            Task {
                await farewell?.value
                // Arriving after the new stream, it would put this app to sleep again.
                await goodnight?.value
                if (inFront || playsHere) && !connectivity.offlineMode { stream.start() }
            }
        }
        downloads.refresh()
        Task { await loadMe() }
    }

    func disappeared() {
        inFront = false
        sync.saveLocal()
        sleepSoon()
    }

    /// The user closes the app: the other devices should see it at once. iOS ends the process when this returns, and it
    /// does not call this for an app that already sleeps.
    func terminated() {
        sync.saveLocal()
        guard !connectivity.offlineMode else { return }
        var request = api.request("POST", "/api/player/leave")
        request.httpBody = try? JSONEncoder().encode(["client_id": api.clientId])
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let answered = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { @Sendable _, _, _ in answered.signal() }.resume()
        _ = answered.wait(timeout: .now() + 2)
    }

    /// In the background iOS lets the app run only while it plays. Before it stops, the other devices should know.
    private func sleepSoon() {
        guard !inFront, !playsHere, sleeping == nil, stream.running else { return }
        let application = UIApplication.shared
        var background = UIBackgroundTaskIdentifier.invalid
        background = application.beginBackgroundTask { application.endBackgroundTask(background) }
        sleeping = Task {
            // Pausing and going on shortly after should not disconnect.
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled && !inFront && !playsHere {
                stream.stop()
                await sync.sleep()
            }
            sleeping = nil
            application.endBackgroundTask(background)
        }
    }

    /// Whether the sound comes from this device, alone or together with others.
    var makesSound: Bool { player.role == .local || (player.role == .party && party.speaking) }

    private var playsHere: Bool { makesSound && player.isPlaying }

    /// A track for a player: the downloaded file, the copy of a song heard before, or the stream with the login. `isLocal`
    /// says that it is a download.
    func playerItem(_ track: Track, lossless: Bool = false) -> (item: AVPlayerItem, isLocal: Bool) {
        if let file = downloads.audioFile(track.youtubeId) { return (AVPlayerItem(url: file), true) }
        if !lossless, let file = recent.file(track.youtubeId) { return (AVPlayerItem(url: file), false) }
        let asset = AVURLAsset(
            url: api.url(MediaPath.stream(track, lossless: lossless)), options: ["AVURLAssetHTTPHeaderFieldsKey": api.headers])
        let item = AVPlayerItem(asset: asset)
        // Enough for a tunnel or a change of network.
        item.preferredForwardBufferDuration = 120
        return (item, false)
    }

    private func playerChanged() {
        engine.update()
        guard !inFront else { return }
        if !playsHere {
            sleepSoon()
        } else if !stream.running && !connectivity.offlineMode {
            // Started from the lock screen or with the headphones.
            stream.start()
        }
    }

    // MARK: Events

    private func receive(_ event: ServerEvent) {
        let data = Data(event.data.utf8)
        func read<T: Decodable>(_ type: T.Type) -> T? { try? Json.decode(type, from: data) }
        if !event.id.isEmpty { versions.see(event.id) }
        switch event.type {
        case "sync":
            guard let state = read(SyncEvent.self) else { return }
            let topics = versions.sync(epoch: state.epoch, versions: state.versions) ?? LiveData.all
            if topics.contains("likes") { likes = [:] }
            live.bump(topics.union(["devices"]))
            // First the party: in one the own session waits.
            state.party.map(party.receive)
            sync.receive(state.player)
        case "player":
            read(PlayerSession.self).map(sync.receive)
        case "party":
            read(PartyView.self).map(party.receive)
        case "player_volume":
            struct Volume: Decodable { var volume: Double?, seq: Int? }
            read(Volume.self).map { sync.receiveVolume($0.volume, seq: $0.seq) }
        case "transfer_request":
            struct Request: Decodable { var transferId: String }
            if let request = read(Request.self) { Task { await sync.acceptTransfer(request.transferId) } }
        case "changed":
            guard let change = read(ChangedEvent.self) else { return }
            if change.topic == "likes", let id = change.trackId, let liked = change.liked {
                setLiked(id, liked)
                if liked { setKept(id) }
            }
            if change.topic == "me" { Task { await loadMe() } }
            if change.topic == "likes" || change.topic == "playlists" { downloads.refresh() }
            if change.topic == "library" { downloads.refreshSoon() }
            live.bump([change.topic])
        case "track":
            struct Changed: Decodable {
                var id: Int
                var status: String
                var youtubeId: String
                var sourceAudio: SourceAudio?
            }
            if let track = read(Changed.self), ["ready", "deleted"].contains(track.status) {
                downloads.refreshSoon()
                if track.status == "ready" {
                    player.updateSource(track.id, youtubeId: track.youtubeId, audio: track.sourceAudio)
                }
            }
            live.bump(["library"])
        case "job", "job_item": live.bump(["jobs"])
        default: break
        }
    }

    // MARK: User

    private func loadMe() async {
        guard let me: Me = try? await api.get("/api/auth/me") else { return }
        setMe(me)
    }

    private func setMe(_ me: Me) {
        // The default was changed in the web app: it counts again.
        if let known = self.me.importPrivate, known != me.importPrivate { chosenPrivate = nil }
        self.me = me
        login.user = me
        Keychain.write(login)
        engine.update()
    }

    func change(
        theme: String? = nil, color: String? = nil, normalizeVolume: Bool? = nil, showRadios: Bool? = nil, crossfadeS: Int? = nil,
        smartShuffleEvery: Int? = nil
    ) {
        struct Body: Encodable {
            var theme: String?, color: String?, normalizeVolume: Bool?, showRadios: Bool?, crossfadeS: Int?, smartShuffleEvery: Int?
        }
        let before = me
        if let theme { me.theme = theme }
        if let color { me.color = color }
        if let normalizeVolume { me.normalizeVolume = normalizeVolume }
        if let showRadios { me.showRadios = showRadios }
        if let smartShuffleEvery { me.smartShuffleEvery = smartShuffleEvery }
        if let crossfadeS { me.crossfadeS = crossfadeS }
        attempt {
            self.setMe(try await self.api.patch(
                "/api/me",
                Body(
                    theme: theme, color: color, normalizeVolume: normalizeVolume, showRadios: showRadios, crossfadeS: crossfadeS,
                    smartShuffleEvery: smartShuffleEvery)))
        } undo: { self.me = before }
    }

    // MARK: Imports

    /// What the user chose since the app was started. All pages share it: whoever switches to private in the search and
    /// then opens an album must not import that one for everybody.
    private var chosenPrivate: Bool?

    /// The switch next to everything that can be imported; it begins as the user set it in the web app.
    var importsPrivate: Bool {
        get { chosenPrivate ?? me.importPrivate ?? false }
        set { chosenPrivate = newValue }
    }

    private struct ImportBody: Encodable {
        var url: String?
        var mode: String?
        var albumIds: [String]?
        /// Left out while the setting is not known: then the server takes it.
        var `private`: Bool?
    }

    func importLink(_ url: String, playlist: Bool = false, undo: @escaping @MainActor () -> Void) {
        attempt(success: "Added to the downloads") {
            let _: JobDetail = try await self.startImport(
                "/api/import", ImportBody(url: url, mode: playlist ? "playlist" : "video"))
        } undo: { undo() }
    }

    func importAlbum(_ id: String) async -> Bool {
        await importMusic("/api/ytmusic/albums/\(escaped(id))/import", ImportBody())
    }

    func importArtist(_ id: String, releases: Set<String>) async -> Bool {
        await importMusic("/api/ytmusic/artists/\(escaped(id))/import", ImportBody(albumIds: releases.sorted()))
    }

    /// Says how much is really new. False when it did not start; then the user has read why.
    private func importMusic(_ path: String, _ body: ImportBody) async -> Bool {
        do {
            let job: JobDetail = try await startImport(path, body)
            toast = Toast(
                text: job.newTracks > 0
                    ? String(localized: "\(job.newTracks) tracks are being downloaded")
                    : String(localized: "Everything is already in the library."))
            return true
        } catch {
            toast = Toast(text: errorText(error))
            return false
        }
    }

    private func startImport(_ path: String, _ body: ImportBody) async throws -> JobDetail {
        var body = body
        body.private = chosenPrivate ?? me.importPrivate
        let job: JobDetail = try await api.post(path, body)
        live.bump(["jobs"])
        return job
    }

    // MARK: Queue

    /// Songs that join the queue when they are downloaded.
    private var waitsForQueue: Set<Int> = []

    func addToQueue(_ tracks: [Track]) {
        sync.addToQueue(tracks)
        // A party answers itself.
        if player.role == .party { return }
        toast = Toast(text: String(localized: "Added to the queue"))
    }

    /// A song of which only the id is known. When it is still being downloaded, it joins the queue afterwards.
    func addToQueue(trackId id: Int) async {
        guard waitsForQueue.insert(id).inserted else { return }
        defer { waitsForQueue.remove(id) }
        var said = false
        while let track: Track = await fetch("/api/tracks/\(id)") {
            if track.isReady { return addToQueue([track]) }
            if track.status == "failed" {
                toast = Toast(text: String(localized: "Could not be downloaded"))
                return
            }
            if !said { toast = Toast(text: String(localized: "Joins the queue as soon as it is downloaded")) }
            said = true
            guard (try? await Task.sleep(for: .seconds(2))) != nil else { return }
        }
    }

    /// A song of YouTube Music; the library gets it first when it does not have it yet.
    func addToQueue(_ song: YtMusicTrack, undo: @escaping @MainActor () -> Void) {
        attempt {
            if let id = song.existingTrackId { return await self.addToQueue(trackId: id) }
            guard let link = song.link else { return }
            let job = try await self.startImport("/api/import", ImportBody(url: link, mode: "video"))
            if let id = job.items.first?.trackId { await self.addToQueue(trackId: id) }
        } undo: { undo() }
    }

    // MARK: Likes

    func isLiked(_ track: Track) -> Bool { likes[track.id] ?? track.liked }

    private func setLiked(_ id: Int, _ liked: Bool) {
        likes[id] = liked
        sync.setLiked(id, liked)
    }

    func toggleLike(_ track: Track) {
        let liked = !isLiked(track)
        setLiked(track.id, liked)
        attempt {
            try await self.changes.like(track, liked)
            if liked {
                self.setKept(track.id)
                self.sync.acceptSuggestion(track.id, to: PlayerContext(type: "liked", id: nil))
            }
            // The server does not tell of what it does not know yet.
            if self.changes.isWaiting { self.live.bump(["likes"]) }
        } undo: { self.setLiked(track.id, !liked) }
    }

    /// Takes a song of the smart shuffle into the playlist that plays.
    func addSuggestion(_ track: Track, to list: Playlist) {
        attempt(success: "Added to “\(list.name)”") {
            try await self.changes.add(track, to: list.id)
            self.sync.acceptSuggestion(track.id, to: PlayerContext(type: "playlist", id: list.id))
            self.live.bump(["playlists"])
        }
    }

    // MARK: Radio

    /// The song of a new radio that the server does not know yet.
    private(set) var startsRadio: Int?
    /// Newer than what the loaded lists say, like `likes`.
    private var kept: Set<Int> = []

    /// A radio loaded the song: it is in no list and disappears unless the user keeps it. A like keeps it as well.
    func isBorrowed(_ track: Track) -> Bool { track.temporary == true && !kept.contains(track.id) && !isLiked(track) }

    /// The title of a private file would have to go to YouTube, and a party plays no private songs, which the ones of a
    /// radio are.
    func canStartRadio(_ track: Track) -> Bool {
        connectivity.online && player.role != .party && track.isReady && !(track.uploaded == true && track.isPrivate)
    }

    /// Plays the song at once; the server adds the songs that follow.
    func startRadio(_ track: Track) {
        struct Body: Encodable { var trackId: Int }
        sync.startRadio(track)
        startsRadio = track.id
        attempt {
            defer { if self.startsRadio == track.id { self.startsRadio = nil } }
            self.answers[Radio.path(track.id)] = try await self.api.send(
                "POST", Radio.start, body: try Json.encode(Body(trackId: track.id)))
            self.live.bump(["radio"])
        }
    }

    var showsRadios: Bool { me.showRadios ?? true }

    /// Takes a radio out of the playlists or puts it back there; whether it plays does not matter.
    func hideRadio(_ seedTrackId: Int, _ hidden: Bool) {
        struct Body: Encodable { var hidden: Bool }
        attempt {
            try await self.api.run("PATCH", Radio.path(seedTrackId), Body(hidden: hidden))
            if hidden { self.toast = Toast(text: String(localized: "The radio is hidden until you start it again.")) }
            self.live.bump(["radio"])
        } undo: { self.live.bump(["radio"]) }
    }

    private func setKept(_ id: Int) {
        kept.insert(id)
        sync.setKept(id)
    }

    func keep(_ track: Track) {
        kept.insert(track.id)
        attempt {
            try await self.api.run("POST", "/api/tracks/\(track.id)/keep")
            self.setKept(track.id)
            self.toast = Toast(text: String(localized: "“\(track.title)” stays in your library"))
            self.live.bump(["radio", "library"])
        } undo: { self.kept.remove(track.id) }
    }

    /// As many songs again as a radio begins with; the server tells when they are there.
    func extendRadio(_ radio: Radio) {
        attempt {
            try await self.api.run("POST", "\(radio.ownPath)/extend")
            self.live.bump(["radio"])
        }
    }

    /// Other songs take the place of those that wait; the server tells when they are there.
    func setRadioMood(_ radio: Radio, _ mood: String, undo: @escaping @MainActor () -> Void) {
        attempt {
            try await self.api.run("PATCH", radio.ownPath, ["mood": mood])
            self.live.bump(["radio"])
        } undo: { undo() }
    }

    /// All songs of a radio; the server downloads those that are not there yet.
    func keepRadio(_ radio: Radio) {
        attempt {
            let after = try Json.decode(Radio.self, from: try await self.api.send("POST", "\(radio.ownPath)/keep"))
            self.setKept(after)
            let loading = after.entries.filter { $0.state == "loading" }.count
            self.toast = Toast(
                text: loading > 0
                    ? String(localized: "All songs stay in your library. Still to be downloaded: \(loading)")
                    : String(localized: "All songs stay in your library"))
            self.live.bump(["radio", "library"])
        }
    }

    /// The player and the lists show as well that the songs stay.
    func setKept(_ radio: Radio) {
        setKept(radio.seedTrackId)
        for entry in radio.entries { if let track = entry.track { setKept(track.id) } }
    }

    // MARK: Requests

    /// Between the attempts to load something; the list never ends.
    static var pauses: some Sequence<Duration> {
        sequence(first: Duration.seconds(2)) { min($0 * 2, .seconds(30)) }
    }

    /// For parts of a page: tries again until it is there or nobody waits for it any more.
    func fetch<T: Decodable>(_ path: String) async -> T? {
        for pause in Self.pauses {
            if !connectivity.online, let answer = offlineAnswer(path) { return try? shown(path, answer) }
            // The view asks again when the connection is back.
            if connectivity.offlineMode { return nil }
            do {
                return try shown(path, try await api.send("GET", path))
            } catch let error as APIError where error.isTemporary {
                guard (try? await Task.sleep(for: pause)) != nil else { return nil }
            } catch {
                return nil
            }
        }
        return nil
    }

    /// Runs a change. When the server refuses it, `undo` takes it back and the user reads why.
    func attempt(
        success: LocalizedStringResource? = nil, _ run: @escaping @MainActor () async throws -> Void,
        undo: (@MainActor () -> Void)? = nil
    ) {
        Task {
            do {
                try await run()
                if let success { toast = Toast(text: String(localized: success)) }
            } catch is CancellationError {
            } catch {
                undo?()
                toast = Toast(text: errorText(error))
            }
        }
    }
}

struct Toast: Equatable {
    var id = UUID()
    var text: String
}

/// Counts the changes of every topic, so that views load again.
@MainActor @Observable
final class LiveData {
    static let all: Set<String> = ["library", "playlists", "likes", "history", "me", "devices", "jobs", "radio"]

    private(set) var counts: [String: Int] = [:]
    @ObservationIgnored private var waiting: Set<String> = []
    @ObservationIgnored private var task: Task<Void, Never>?

    func count(_ topics: [String]) -> Int { topics.reduce(0) { $0 + (counts[$1] ?? 0) } }

    /// An import changes many things at once; views load at most every 0.5 s.
    func bump(_ topics: Set<String>) {
        waiting.formUnion(topics)
        guard task == nil, !waiting.isEmpty else { return }
        task = Task {
            try? await Task.sleep(for: .milliseconds(500))
            for topic in waiting { counts[topic, default: 0] += 1 }
            waiting = []
            task = nil
        }
    }
}

/// The last session, for a start without a connection.
struct SessionFile: Sendable {
    private let url: URL
    private let queue = DispatchQueue(label: "session")

    init(userId: Int) {
        url = Files.folder("sessions").appending(path: "\(userId).json")
    }

    func read() -> LocalSession? {
        (try? Data(contentsOf: url)).flatMap { try? Json.decode(LocalSession.self, from: $0) }
    }

    func write(_ session: LocalSession) {
        queue.async { [url] in try? Json.encode(session).write(to: url, options: .atomic) }
    }
}

/// Likes and changes of playlists that wait for a connection. In the folder that another server does not get.
struct ChangeFile: Sendable {
    private let url: URL

    init(userId: Int) {
        url = Files.folder("sessions").appending(path: "changes-\(userId).json")
    }

    func read() -> StoredChanges {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(StoredChanges.self, from: $0) } ?? StoredChanges()
    }

    func write(_ changes: StoredChanges) {
        if changes.isEmpty {
            try? FileManager.default.removeItem(at: url)
        } else {
            try? JSONEncoder().encode(changes).write(to: url, options: .atomic)
        }
    }
}

/// Plays that wait for a connection.
struct PlayFile: Sendable {
    private let url: URL

    init(userId: Int) {
        url = Files.folder("sessions").appending(path: "plays-\(userId).json")
    }

    func read() -> [WaitingPlay] {
        (try? Data(contentsOf: url)).flatMap { try? Json.decode([WaitingPlay].self, from: $0) } ?? []
    }

    func write(_ plays: [WaitingPlay]) {
        try? Json.encode(plays).write(to: url, options: .atomic)
    }
}
