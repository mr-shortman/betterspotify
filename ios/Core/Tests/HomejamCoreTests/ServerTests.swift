/// Two apps of one user against a running server (`ios/ci/demo_server.py`); skipped without `SERVER`.
import Foundation
import Testing

@testable import HomejamCore

private let server = ProcessInfo.processInfo.environment["SERVER"].flatMap { $0.isEmpty ? nil : URL(string: $0) }

/// One phone: model, sync and event stream.
@MainActor
private final class Phone {
    let id = randomId()
    let api: API
    let model = PlayerModel()
    let sync: PlayerSync
    let party: PartySync
    var timeline: PartyTimeline?
    var messages: [PartySync.Message] = []
    let connectivity: Connectivity
    var stream: ServerStream!
    var topics: [String] = []
    var saved: LocalSession?
    /// Stands for a lost connection.
    let line = Line()

    final class Line: PlayerTransport, @unchecked Sendable {
        var api: API!
        var cut = false
        func send(_ method: String, _ path: String, body: Data?) async throws -> Data {
            if cut { throw APIError.offline }
            return try await api.send(method, path, body: body)
        }
    }

    init(_ name: String, token: String, local: LocalSession? = nil, deviceId: String? = nil) {
        let deviceId = deviceId ?? id
        api = API(server: server!, token: token, clientId: id)
        line.api = api
        connectivity = Connectivity(retry: .milliseconds(200)) { [line] in !line.cut }
        var settings = PlayerSync.Settings()
        settings.report = .milliseconds(500)
        settings.retry = .milliseconds(200)
        var save: (LocalSession) -> Void = { _ in }
        sync = PlayerSync(
            model: model, transport: line, clientId: id, deviceId: deviceId, connectivity: connectivity, local: local,
            settings: settings, isDownloaded: { _ in true }, save: { save($0) })
        party = PartySync(model: model, session: sync, transport: line, clientId: id)
        save = { [weak self] in self?.saved = $0 }
        party.onTimeline = { [weak self] in self?.timeline = $0 }
        party.onMessage = { [weak self] in self?.messages.append($0) }
        let path = "/api/events?client_id=\(id)&device_id=\(deviceId)&name=\(name)&type=phone&party=true"
        stream = ServerStream(
            api: api, path: { path },
            handlers: .init(
                onEvent: { [weak self] in self?.receive($0) },
                isCurrent: { [weak self] in
                    guard let self else { return true }
                    return self.sync.isCurrent($0) && self.party.isCurrent($0)
                }, onLoggedOut: {}, onTrouble: {}))
    }

    func start() {
        sync.start(streamed: true)
        stream.start()
    }

    /// Also takes over from a device of an earlier test, which the server still waits for.
    func startActive() async throws {
        start()
        await waitUntil("the first session") { saved != nil }
        if model.role == .remote { try await sync.transferHere() }
    }

    func stop() {
        stream.stop()
        party.stop()
        sync.stop()
        connectivity.stop()
    }

    private func receive(_ event: ServerEvent) {
        let data = Data(event.data.utf8)
        switch event.type {
        case "sync":
            guard let state = try? Json.decode(SyncEvent.self, from: data) else { return }
            state.party.map(party.receive)
            sync.receive(state.player)
        case "party": (try? Json.decode(PartyView.self, from: data)).map(party.receive)
        case "player": (try? Json.decode(PlayerSession.self, from: data)).map(sync.receive)
        case "changed": (try? Json.decode(ChangedEvent.self, from: data)).map { topics.append($0.topic) }
        case "transfer_request":
            struct Request: Decodable { var transferId: String }
            if let request = try? Json.decode(Request.self, from: data) {
                Task { await sync.acceptTransfer(request.transferId) }
            }
        default: break
        }
    }

    func waitUntil(
        _ what: Comment, tries: Int = 60, line: SourceLocation = #_sourceLocation, _ done: () -> Bool
    ) async {
        for _ in 0..<tries where !done() { try? await Task.sleep(for: .milliseconds(50)) }
        #expect(done(), what, sourceLocation: line)
    }
}

@Suite(.enabled(if: server != nil)) @MainActor
struct ServerTests {
    /// Every test has a user of its own.
    private func login(_ username: String) async throws -> String {
        struct Body: Encodable { var username: String, password = "demodemo", deviceName = "Test" }
        let login: Login = try await API(server: server!, token: nil, clientId: "x")
            .post("/api/auth/app-login", Body(username: ProcessInfo.processInfo.environment["ONE_USER"] ?? username))
        return login.token
    }

    private func tracks(_ phone: Phone) async throws -> [Track] {
        let page: Page<Track> = try await phone.api.get("/api/tracks?limit=20&sort=title&status=ready")
        return page.items
    }

    @Test func findsOnlyARealServer() async throws {
        #expect(try await API.findServer(server!.absoluteString + "/login") == server)
        await #expect(throws: APIError(status: 0, code: "no_server")) { try await API.findServer("http://localhost:1") }
        await #expect(throws: APIError(status: 400, code: "invalid_server")) { try await API.findServer("no address") }
    }

    @Test func everyAnswerCanBeRead() async throws {
        let api = API(server: server!, token: try await login("demo"), clientId: "x")
        let _: Me = try await api.get("/api/auth/me")
        let home: HomeData = try await api.get("/api/home")
        #expect(!home.isEmpty)
        let lists: [Playlist] = try await api.get("/api/playlists?scope=library")
        let _: PlaylistDetail = try await api.get("/api/playlists/\(lists[0].id)")
        let _: PlayerSession = try await api.get("/api/player")
        let artists: [Artist] = try await api.get("/api/artists")
        let artist: ArtistDetail = try await api.get("/api/artists/\(artists[0].id)")
        let _: AlbumDetail = try await api.get("/api/albums/\(artist.albums[0].id)")
        let found: SearchResult = try await api.get("/api/search?q=ember")
        #expect(!found.tracks.isEmpty)
        let music: YtMusicSearchResult = try await api.get("/api/ytmusic/search?q=tide")
        let _: YtMusicAlbum = try await api.get("/api/ytmusic/albums/\(music.albums[0].browseId)")
        let singer: YtMusicArtist = try await api.get("/api/ytmusic/artists/\(music.artists[0].channelId)")
        #expect(singer.groups.map(\.kind) == ["album", "ep", "single"])
        let _: [HistoryEntry] = try await api.get("/api/history")
        let _: [Device] = try await api.get("/api/devices")
        let _: [Track] = try await api.get("/api/likes")
        struct Import: Encodable { var url: String, mode = "video" }
        let job: JobDetail = try await api.post(
            "/api/import", Import(url: "https://music.youtube.com/watch?v=\(music.songs[0].youtubeId!)"))
        let jobs: [Job] = try await api.get("/api/import/jobs")
        #expect(jobs.contains { $0.id == job.id })
        await #expect(throws: APIError(status: 404, code: "track_not_found", message: "Track not found")) {
            let _: Track = try await api.get("/api/tracks/99999")
        }
        let wrong = API(server: server!, token: "ba_wrong", clientId: "x")
        await #expect { let _: Me = try await wrong.get("/api/auth/me") } throws: { ($0 as? APIError)?.status == 401 }
    }

    @Test func importsAnArtistOnlyForTheUser() async throws {
        let mine = API(server: server!, token: try await login("private"), clientId: "x")
        let theirs = API(server: server!, token: try await login("offline"), clientId: "y")
        struct Import: Encodable { var albumIds: [String], `private`: Bool }
        let job: JobDetail = try await mine.post(
            "/api/ytmusic/artists/UCdemo000000000000000000/import", Import(albumIds: ["MPREb_demo1"], private: true))
        #expect(job.items.count == 2)
        let jobs: [Job] = try await mine.get("/api/import/jobs")
        #expect(jobs.first { $0.id == job.id }?.isPrivate == true)
        let artist: YtMusicArtist = try await mine.get("/api/ytmusic/artists/UCdemo000000000000000000")
        #expect(artist.releases.first { $0.title == "Undertow" }?.isImported == true)
        let found: SearchResult = try await mine.get("/api/search?q=driftwood")
        #expect(found.tracks.map(\.isPrivate) == [true])
        let hidden: SearchResult = try await theirs.get("/api/search?q=driftwood")
        #expect(!hidden.tracks.contains { $0.id == found.tracks[0].id })
    }

    @Test func swipesBetweenTracks() async throws {
        let phone = Phone("One", token: try await login("swipe"))
        try await phone.startActive()
        defer { phone.stop() }
        let songs = Array(try await tracks(phone).prefix(3))
        phone.sync.playContext(songs, at: 1, context: PlayerContext(type: "tracks"))
        #expect(phone.sync.neighbors.before?.id == songs[0].id && phone.sync.neighbors.after?.id == songs[2].id)
        phone.sync.setPosition(ms: 60000)
        phone.sync.previousTrack()
        #expect(phone.model.current?.id == songs[0].id, "not the beginning of the same track")
        #expect(phone.sync.neighbors.before == nil)
        phone.sync.jump(to: 2)
        #expect(phone.sync.neighbors.after == nil)
        phone.sync.setRepeat(.all)
        #expect(phone.sync.neighbors.after?.id == songs[0].id)
    }

    @Test func theSmartShuffleAddsSongsUntilItIsSwitchedOff() async throws {
        let token = try await login("smart")
        let one = Phone("One", token: token), two = Phone("Two", token: token)
        try await one.startActive()
        two.start()
        defer { one.stop(); two.stop() }
        let songs = Array(try await tracks(one).prefix(8))
        let liked = PlayerContext(type: "liked")
        one.sync.setShuffle(.smart)
        one.sync.playContext(songs, at: 2, context: liked)
        // Runs on whatever order the server has made of it.
        one.sync.next()
        await one.waitUntil("suggestions") { one.model.suggested.count == 2 }
        await two.waitUntil("the same on the second app") {
            two.model.queue == one.model.queue && two.model.suggested == one.model.suggested
        }
        #expect(two.model.shuffleMode(in: liked) == .smart)
        #expect(one.model.index == 1)
        #expect(one.model.suggested.isDisjoint(with: songs.map(\.id)))

        let kept = try #require(two.model.suggested.first)
        two.sync.acceptSuggestion(kept, to: liked)
        await one.waitUntil("one of them is kept") { one.model.suggested.count == 1 && !one.model.suggested.contains(kept) }
        two.sync.setShuffle(.off)
        await one.waitUntil("the other one is gone") {
            !one.model.shuffle && one.model.queue.map(\.id) == songs.map(\.id) + [kept]
        }
    }

    @Test func oneAppPlaysTheOtherControls() async throws {
        let token = try await login("control")
        let one = Phone("One", token: token), two = Phone("Two", token: token)
        try await one.startActive()
        two.start()
        defer { one.stop(); two.stop() }
        let songs = try await tracks(one)
        one.sync.playContext(songs, at: 2, context: PlayerContext(type: "tracks"))
        #expect(one.model.isPlaying && one.model.current?.id == songs[2].id, "starts at once")
        await two.waitUntil("the second app shows the music of the first") {
            two.model.role == .remote && two.model.current?.id == songs[2].id && two.model.isPlaying
        }
        #expect(one.model.role == .local && one.sync.active)
        two.sync.next()
        await one.waitUntil("next on the second app") { one.model.current?.id == songs[3].id }
        #expect(one.model.isPlaying && one.model.role == .local)
        two.sync.setShuffle(.on)
        await one.waitUntil("shuffle") { one.model.shuffle && one.model.queue == two.model.queue }
        #expect(one.model.queue.map(\.id) != songs.map(\.id))
        two.sync.setShuffle(.off)
        await one.waitUntil("shuffle off") { !one.model.shuffle }
        #expect(one.model.queue.map(\.id) == songs.map(\.id))
        let seeks = one.model.seeks
        two.sync.seek(toMs: 20000)
        // The server adds the time that went by until its answer.
        await one.waitUntil("seek") { (20000..<25000).contains(one.model.positionMs) && one.model.seeks > seeks }

        try await two.sync.transferHere()
        await one.waitUntil("the music moved") { one.model.role == .remote }
        await two.waitUntil("here now") { two.model.role == .local && two.model.isPlaying && two.sync.active }
        try await two.sync.transfer(kind: "client", id: one.id)
        await two.waitUntil("and back, after the first app agreed") { two.model.role == .remote }
        #expect(one.model.role == .local && one.model.isPlaying)

        // Both at once: nothing may get lost or stuck.
        one.sync.addToQueue([songs[0]])
        two.sync.addToQueue([songs[1]])
        two.sync.setRepeat(.all)
        let expected = songs.count + 2
        await one.waitUntil("both additions") { one.model.queue.count == expected && one.model.repeatMode == .all }
        await two.waitUntil("same queue") { two.model.queue == one.model.queue }
        await two.waitUntil("both know what is queued") { two.model.queued == one.model.queued }
        #expect(one.model.queued.count == 2)
        one.sync.pause()
        await two.waitUntil("paused") { !two.model.isPlaying }
        one.sync.clearUpcoming()
        one.sync.setRepeat(.off)
        await two.waitUntil("cleared") { two.model.upcoming.isEmpty && two.model.repeatMode == .off }
    }

    /// The same steps as `Account.startRadio`.
    @Test func aRadioGoesOnWithSongsOfTheServer() async throws {
        struct Start: Encodable { var trackId: Int }
        let phone = Phone("Radio", token: try await login("radio"))
        try await phone.startActive()
        defer { phone.stop() }
        let songs = try await tracks(phone)
        phone.sync.playContext(songs, at: 1, context: PlayerContext(type: "tracks"))
        phone.sync.addToQueue([songs[5]])
        await phone.waitUntil("plays") { phone.sync.active }
        phone.sync.setPosition(ms: 9000)
        phone.sync.startRadio(songs[1])
        #expect(phone.model.queue.map(\.id) == [songs[1].id, songs[5].id], "the queued song stays, the rest of the list goes")
        #expect(phone.model.positionMs == 9000 && phone.model.isPlaying, "the song goes on")
        let started: Radio = try await phone.api.post(Radio.start, Start(trackId: songs[1].id))
        #expect(started.seedTrackId == songs[1].id)

        // The server looks every two seconds, and a download of the demo takes one.
        await phone.waitUntil("the first song of the radio", tries: 400) { phone.model.queue.count > 2 }
        let song = try #require(phone.model.queue.dropFirst(2).first)
        #expect(song.temporary == true && song.isPrivate && song.isReady && phone.model.isPlaying)
        #expect(phone.model.context == PlayerContext(type: PlayerContext.radio, id: songs[1].id))
        let radio: Radio = try await phone.api.get(Radio.path(songs[1].id))
        #expect(!radio.starting && radio.notice == nil)
        #expect(radio.entries.first { $0.track?.id == song.id }?.new == true)
        #expect(radio.entries.contains { $0.track == nil }, "some are only announced")

        let kept: Track = try await phone.api.post("/api/tracks/\(song.id)/keep", [String: String]())
        #expect(kept.temporary == false)
        phone.sync.setKept(song.id)
        #expect(phone.model.queue.first { $0.id == song.id }?.temporary == false)
        await phone.waitUntil("the page hears of it") { phone.topics.contains("radio") }

        // It stands among the playlists until it is hidden.
        struct Hide: Encodable { var hidden: Bool }
        #expect(radio.seed?.id == songs[1].id)
        var listed: [RadioRef] = try await phone.api.get(RadioRef.path)
        #expect(listed.map(\.seed.id) == [songs[1].id])
        let hidden: Radio = try await phone.api.patch(radio.ownPath, Hide(hidden: true))
        #expect(hidden.hidden == true)
        listed = try await phone.api.get(RadioRef.path)
        #expect(listed.isEmpty)

        // More songs, and then all of them.
        struct Name: Encodable { var name: String }
        let nothing: [String: String] = [:]
        let asked: Radio = try await phone.api.post("\(radio.ownPath)/extend", nothing)
        #expect(asked.extending == true)
        var longer = asked
        for _ in 0..<50 where longer.extending == true {
            try await Task.sleep(for: .milliseconds(200))
            longer = try await phone.api.get(radio.ownPath)
        }
        #expect(longer.entries.count == radio.entries.count + 25, "a whole round")
        #expect((longer.unkept ?? 0) > 0)
        let made: Playlist = try await phone.api.post("\(radio.ownPath)/playlist", Name(name: "Evening"))
        #expect(made.trackCount == longer.entries.count + 1, "the first song as well")
        let all: Radio = try await phone.api.post("\(radio.ownPath)/keep", nothing)
        #expect(all.unkept == 0)
        try await phone.api.run("DELETE", "/api/playlists/\(made.id)")
        try await phone.api.run("DELETE", "/api/radio/feedback")
        phone.sync.pause()
        await phone.waitUntil("paused") { !phone.model.isPlaying }
    }

    @Test func tapBeforeTheSessionIsKnown() async throws {
        let token = try await login("tap")
        var songs: [Track] = []
        for round in 0..<12 {
            let phone = Phone("Tap", token: token), other = Phone("Other", token: token)
            if songs.isEmpty { songs = try await tracks(phone) }
            phone.start()
            other.start()
            // Before the stream answers, while the queue is loading, and after it.
            try await Task.sleep(for: .milliseconds(round * 4))
            phone.sync.playContext(songs, at: round, context: PlayerContext(type: "tracks"))
            await other.waitUntil("round \(round)") {
                other.model.current?.id == songs[round].id && other.model.isPlaying && other.model.role == .remote
            }
            #expect(phone.sync.active && phone.model.isPlaying && phone.model.index == round)
            phone.sync.pause()
            await other.waitUntil("paused") { !other.model.isPlaying }
            await phone.sync.sleep()
            phone.stop()
            other.stop()
        }
    }

    @Test func aSleepingPhoneStaysInTheList() async throws {
        let token = try await login("sleep")
        let phone = Phone("Sleeper", token: token), other = Phone("Other", token: token)
        try await phone.startActive()
        other.start()
        defer { phone.stop(); other.stop() }
        phone.sync.playContext(try await tracks(phone), context: PlayerContext(type: "tracks"))
        await other.waitUntil("it plays") { other.model.role == .remote && other.model.isPlaying }
        phone.sync.pause()
        await other.waitUntil("paused") { !other.model.isPlaying }
        phone.stream.stop()
        await phone.sync.sleep()
        await other.waitUntil("nobody is active") { other.model.role == .local }
        let devices: [Device] = try await other.api.get("/api/devices")
        // The server on GitHub may be older than this.
        guard devices.contains(where: { $0.id == phone.id && $0.online }) else { return }
        phone.stream.start()
        await phone.waitUntil("awake") { phone.model.role == .local && phone.model.current != nil }
        try await Task.sleep(for: .milliseconds(300))
        #expect(phone.model.notice == nil && other.model.notice == nil)
    }

    /// The pause did not get through before iOS stopped the app, so for the server the phone was lost while it played.
    @Test func aPhoneIsNotToldThatItWasLostItself() async throws {
        let token = try await login("lost")
        let phone = Phone("Sleeper", token: token), other = Phone("Other", token: token)
        try await phone.startActive()
        other.start()
        defer { phone.stop(); other.stop() }
        phone.sync.playContext(try await tracks(phone), context: PlayerContext(type: "tracks"))
        await other.waitUntil("it plays") { other.model.role == .remote && other.model.isPlaying }
        phone.line.cut = true
        phone.stream.stop()
        phone.sync.pause()
        await phone.sync.sleep()
        try await phone.api.run("POST", "/api/player/leave", ["client_id": phone.id])
        await other.waitUntil("the others hear of it") { other.model.notice?.code == "target_lost" }
        phone.line.cut = false
        phone.stream.start()
        await phone.waitUntil("awake") { phone.connectivity.online && phone.sync.isSynced }
        #expect(phone.model.notice == nil)
    }

    /// iOS ended the app while it played, and the user opens it again before the server gave the old process up.
    @Test func aNewStartIsNotToldThatTheOldOneWasLost() async throws {
        let token = try await login("restart")
        let old = Phone("Phone", token: token, deviceId: "restarted"), other = Phone("Other", token: token)
        try await old.startActive()
        other.start()
        defer { other.stop() }
        old.sync.playContext(try await tracks(old), context: PlayerContext(type: "tracks"))
        await other.waitUntil("it plays") { other.model.role == .remote && other.model.isPlaying }
        old.stop()
        let new = Phone("Phone", token: token, deviceId: "restarted")
        new.start()
        defer { new.stop() }
        await new.waitUntil("the old one still counts") { new.model.role == .remote && new.model.current != nil }
        try await new.api.run("POST", "/api/player/leave", ["client_id": old.id])
        await other.waitUntil("the others hear of it") { other.model.notice?.code == "target_lost" }
        await new.waitUntil("nobody is active") { new.model.role == .local && !new.model.isPlaying }
        #expect(new.model.notice == nil)
    }

    @Test func playsOnWithoutConnection() async throws {
        let phone = Phone("Alone", token: try await login("offline"))
        try await phone.startActive()
        defer { phone.stop() }
        let songs = try await tracks(phone)
        phone.sync.playContext(songs, at: 0, context: PlayerContext(type: "tracks"))
        await phone.waitUntil("active") { phone.sync.active }
        phone.line.cut = true
        await phone.connectivity.check()
        phone.sync.ended()
        phone.sync.ended()
        #expect(phone.model.index == 2 && phone.model.isPlaying)
        await phone.waitUntil("remembered") { phone.saved?.changedOffline == true && phone.saved?.index == 2 }
        phone.line.cut = false
        await phone.waitUntil("back online") { phone.connectivity.online && phone.sync.active }
        await phone.waitUntil("the server knows it") { phone.saved?.changedOffline == false }
        let session: PlayerSession = try await phone.api.get("/api/player")
        #expect(session.index == 2 && session.isPlaying && session.trackId == songs[2].id)
        phone.sync.pause()
        await phone.waitUntil("paused") { phone.saved != nil }
    }

    @Test func startsWithoutConnection() async throws {
        let songs = (1...3).map { track($0) }
        var local = LocalSession()
        local.queue = songs
        local.index = 1
        local.positionMs = 5000
        local.revision = -5
        let phone = Phone("Offline", token: "ba_x", local: local)
        phone.line.cut = true
        phone.sync.start(streamed: false)
        defer { phone.stop() }
        await phone.waitUntil("the last queue") { phone.model.current?.id == 2 }
        #expect(!phone.model.isPlaying && phone.model.positionMs == 5000)
        phone.sync.play()
        #expect(phone.model.isPlaying)
    }

    @Test func offlineModeBringsBackWhatWasHeard() async throws {
        let token = try await login("mode")
        let phone = Phone("Phone", token: token)
        let tracks = Array(try await tracks(phone).prefix(3))
        try await phone.startActive()
        phone.sync.playContext(tracks, context: PlayerContext(type: "tracks"))
        await phone.waitUntil("the server knows it") { phone.sync.active }
        await phone.sync.part()
        phone.line.cut = true
        phone.stream.stop()
        phone.connectivity.setOfflineMode(true)
        #expect(phone.model.isPlaying)
        let given: PlayerSession = try await phone.api.get("/api/player")
        #expect(given.active == nil && !given.isPlaying)

        phone.sync.next()
        phone.sync.pause()
        phone.line.cut = false
        phone.connectivity.setOfflineMode(false)
        phone.stream.start()
        await phone.waitUntil("back") { phone.connectivity.online }
        try await Task.sleep(for: .milliseconds(500))
        let after: PlayerSession = try await phone.api.get("/api/player")
        #expect(after.index == 1 && !after.isPlaying)
        #expect(phone.model.state.index == 1)
        phone.stop()
    }

    @Test func forksAndMergesPlaylists() async throws {
        let api = API(server: server!, token: try await login("tap"), clientId: "x")
        struct New: Encodable { var name: String }
        struct Tracks: Encodable { var trackIds: [Int] }
        struct Merge: Encodable { var sourceIds: [Int], targetId: Int? = nil, name: String? = nil }
        let page: Page<Track> = try await api.get("/api/tracks?limit=5&sort=title&status=ready")
        let ids = page.items.map(\.id)
        let one: Playlist = try await api.post("/api/playlists", New(name: "One"))
        let two: Playlist = try await api.post("/api/playlists", New(name: "Two"))
        let _: AddedTracks = try await api.post("/api/playlists/\(one.id)/tracks", Tracks(trackIds: Array(ids[0..<3])))
        let _: AddedTracks = try await api.post("/api/playlists/\(two.id)/tracks", Tracks(trackIds: Array(ids[2..<5])))
        var made = [one.id, two.id]
        do {
            let copy: Playlist = try await api.post("/api/playlists/\(one.id)/fork", New(name: "Copy"))
            made.append(copy.id)
            #expect(copy.name == "Copy" && copy.trackCount == 3 && copy.isOwner)
            let new: PlaylistMerge = try await api.post(
                "/api/playlists/merge", Merge(sourceIds: [one.id, two.id], name: "Both"))
            made.append(new.playlist.id)
            #expect(new.added == 5 && new.skipped == 1 && new.playlist.name == "Both")
            let same: PlaylistMerge = try await api.post(
                "/api/playlists/merge", Merge(sourceIds: [two.id], targetId: one.id))
            #expect(same.playlist.id == one.id && same.added == 2 && same.playlist.trackCount == 5)
            let detail: PlaylistDetail = try await api.get("/api/playlists/\(one.id)")
            #expect(SortChoice(.title).sorted(detail.entries).map(\.id) == ids && !detail.entries[0].addedAt.isEmpty)
        } catch let error as APIError where error.status == 404 || error.status == 405 {
            // The server on GitHub may be older than these.
        }
        for id in made { try await api.run("DELETE", "/api/playlists/\(id)") }
    }

    @Test func partyOfTwo() async throws {
        let one = Phone("One", token: try await login("host")), two = Phone("Two", token: try await login("friend"))
        let time: ServerClock.Answer? = try? await one.api.get("/api/time")
        // The server on GitHub may be older than the party mode.
        guard time != nil else { return }
        try await one.startActive()
        two.start()
        defer { one.stop(); two.stop() }
        if one.party.party != nil { try await one.party.leave(forAll: true) }
        if two.party.party != nil { try await two.party.leave(forAll: true) }
        let songs = try await tracks(one)
        one.sync.playContext(Array(songs[0..<3]), at: 0, context: PlayerContext(type: "tracks"))
        await one.waitUntil("the own music") { one.sync.active && one.model.isPlaying }

        try await one.party.start(open: false)
        #expect(one.model.role == .party && one.party.party?.host.username == "host")
        await one.waitUntil("the queue of the host") { one.model.queue.map(\.id) == songs[0..<3].map(\.id) }
        let users: [UserRef] = try await one.api.get("/api/party/users")
        let friend = try #require(users.first { $0.username == "friend" })
        try await one.party.change("POST", "/invitations", ["user_ids": [friend.id]])
        await two.waitUntil("invited") { !two.party.invitations.isEmpty }
        try await two.party.accept(two.party.invitations[0])
        await two.waitUntil("sees the party") { two.model.role == .party && two.model.queue == one.model.queue }
        await one.waitUntil("sees the friend") { one.party.party?.members.count == 2 }

        try await two.party.setSpeaking(true)
        try await one.party.setSpeaking(true)
        #expect(two.party.speaking)
        if !one.model.isPlaying { one.sync.play() }
        await two.waitUntil("both play the same at the same time") {
            guard let a = one.timeline, let b = two.timeline else { return false }
            return a.playing && b.playing && a.sounds(like: b) && b.next?.track.id == songs[1].id
        }
        await two.waitUntil("the clock is known") {
            guard let line = two.timeline, let start = two.party.clock.localTime(of: line.startAtMs) else { return false }
            let heard = ServerClock.local - start
            return heard > 0 && abs(heard - Double(two.model.positionMs)) < 700
        }

        two.sync.playContext(songs, at: 7, context: PlayerContext(type: "tracks"))
        await one.waitUntil("a tap adds the song") { one.model.queue.count == 4 && one.model.upcomingQueued == 1 }
        #expect(one.model.queue[1].id == songs[7].id && one.model.index == 0)
        #expect(one.party.entries[1].addedBy?.name == "friend")
        await two.waitUntil("says so") { two.messages == [.added(title: songs[7].title)] }
        // Both skip at once: one song is skipped.
        one.sync.next()
        two.sync.next()
        await one.waitUntil("one song further") { one.model.current?.id == songs[7].id }
        try await Task.sleep(for: .milliseconds(400))
        #expect(one.model.current?.id == songs[7].id && two.model.current?.id == songs[7].id)
        two.sync.seek(toMs: 10000)
        await one.waitUntil("seek") { (10000..<14000).contains(one.model.positionMs) }
        one.sync.move(from: 3, to: 2)
        await two.waitUntil("moved") { two.model.queue.map(\.id).suffix(2) == [songs[2].id, songs[1].id] }
        two.sync.remove(at: 3)
        await one.waitUntil("removed") { one.model.queue.count == 3 }
        one.sync.setShuffle(.on)
        two.sync.setRepeat(.all)
        one.party.setCrossfade(seconds: 5)
        await two.waitUntil("the modes are the same for both") {
            two.model.shuffle && one.model.repeatMode == .all && one.party.party?.crossfadeS == 5
                && (two.timeline?.overlapMs ?? 0) > 0 && one.timeline?.overlapMs == two.timeline?.overlapMs
        }
        one.sync.pause()
        await two.waitUntil("paused") { !two.model.isPlaying && two.timeline?.playing == false }

        try await two.party.leave()
        #expect(two.model.role != .party && two.timeline == nil && !two.party.speaking)
        await one.waitUntil("alone again") { one.party.party?.members.count == 1 }
        try await one.party.leave(forAll: true)
        await one.waitUntil("the own queue is back") {
            one.model.role == .local && one.model.queue.map(\.id) == songs[0..<3].map(\.id)
        }
        one.sync.play()
        await one.waitUntil("and plays") { one.sync.active && one.model.isPlaying }
        one.sync.pause()
        await one.waitUntil("paused at the end") { !one.model.isPlaying }
    }

    @Test func loadsWholeSongs() async throws {
        let one = Phone("One", token: try await login("likes"))
        let song = try #require(try await tracks(one).first)
        let file = try await one.api.song(song)
        defer { try? FileManager.default.removeItem(at: file) }
        #expect(try Data(contentsOf: file) == (try await one.api.send("GET", MediaPath.stream(song))))
        await #expect(throws: APIError.self) {
            _ = try await one.api.song(Track(id: 999_999, youtubeId: "x", title: "", artist: song.artist, status: "ready"))
        }
        one.api.gate.isClosed = true
        await #expect(throws: APIError.offlineMode) { _ = try await one.api.song(song) }
    }

    @Test func likesReachTheOtherApp() async throws {
        let token = try await login("likes")
        let one = Phone("One", token: token), two = Phone("Two", token: token)
        one.start()
        two.start()
        defer { one.stop(); two.stop() }
        try await Task.sleep(for: .milliseconds(500))
        let songs = try await tracks(one)
        try await one.api.run("PUT", "/api/likes/\(songs[4].id)")
        try await one.api.run("DELETE", "/api/likes/\(songs[4].id)")
        await two.waitUntil("likes changed") { two.topics.contains("likes") }
    }

    @Test func changesWithoutAConnectionReachTheServer() async throws {
        let one = Phone("One", token: try await login("changes"))
        let songs = try await tracks(one)
        let me: Me = try await one.api.get("/api/auth/me")
        var online = false
        let changes = ChangeOutbox(transport: one.api, me: UserRef(id: me.id, username: me.username), isOnline: { online })
        let made = try await changes.create(name: "Made offline", description: "On the train")
        for song in songs[0..<3] { try await changes.add(song, to: made.id) }
        try await changes.order(made.id, [songs[2].id, songs[0].id, songs[1].id])
        try await changes.remove(songs[0].id, from: made.id)
        try await changes.edit(made.id, name: "Train", description: "", visibility: "private")
        try await changes.like(songs[5], true)

        func playlist() async throws -> PlaylistDetail {
            let path = changes.realPath("/api/playlists/\(made.id)")
            let answer = changes.isLocal(path) ? nil : try await one.api.send("GET", path)
            return try Json.decode(PlaylistDetail.self, from: try #require(changes.complete(path, answer)))
        }
        let before = try await playlist()
        #expect(before.tracks.map(\.id) == [songs[2].id, songs[1].id])
        online = true
        await changes.sendWaiting()
        #expect(!changes.isWaiting)
        let after = try await playlist()
        // The same as without the connection, apart from what only the server knows.
        #expect(after.id > 0 && after.name == before.name && after.name == "Train")
        #expect(after.tracks.map(\.id) == before.tracks.map(\.id))
        #expect(after.trackCount == before.trackCount && after.durationS == before.durationS)
        #expect(after.isOwner == before.isOwner && after.canReorder == before.canReorder)
        let likes: [Track] = try await one.api.get("/api/likes")
        #expect(likes.first?.id == songs[5].id)
        try await changes.like(songs[5], false)
        try await changes.delete(made.id)
        await #expect(throws: APIError(status: 404, code: "playlist_not_found", message: "Playlist not found")) { _ = try await playlist() }
    }

    @Test func searchesOnYouTubeAndBySound() async throws {
        let one = Phone("One", token: try await login("likes"))
        let videos: [YoutubeVideo] = try await one.api.get("/api/youtube/search?q=live")
        #expect(videos.allSatisfy { $0.song.link != nil })
        let found: SoundSearchResult = try await one.api.get("/api/search/sound?limit=50&q=\(escaped("rainy evening"))")
        #expect(["ready", "not_analyzed", "not_ready", "off"].contains(found.status))
        let song = try #require(try await tracks(one).first)
        let _: SimilarTracks = try await one.api.get("/api/tracks/\(song.id)/similar")
    }
}
