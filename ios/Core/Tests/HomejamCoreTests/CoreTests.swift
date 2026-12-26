import Foundation
import Testing

@testable import HomejamCore

private func song(_ id: Int) -> Track {
    Track(
        id: id, youtubeId: "video\(id)", title: "Song \(id)", artist: ArtistRef(id: 1, name: "Artist"), status: "ready",
        hasCover: false, liked: false)
}

private func entry(_ id: Int, _ state: String = "ready", result: String? = nil, known: Bool = true) -> RadioEntry {
    RadioEntry(
        youtubeId: "video\(id)", title: "Song \(id)", artists: [], state: state, new: true, result: result,
        track: known ? song(id) : nil)
}

private func radio(_ entries: [RadioEntry], seed: Track? = song(1)) -> Radio {
    Radio(seedTrackId: 1, title: "Song 1", artist: "Artist", starting: false, seed: seed, entries: entries)
}

@Test func losslessPlaybackKeepsTheDownloadPathStable() throws {
    let json = """
        {"id":5,"youtube_id":"orig","title":"Test","artist":{"id":1,"name":"Band"},
         "status":"ready","has_cover":false,"liked":false,
         "source_audio":{"codec":"flac","sample_rate":44100,"bit_depth":16,"channels":2,
                         "size_bytes":123,"flac":true,"lossless":true}}
        """
    let track = try Json.decode(Track.self, from: Data(json.utf8))
    #expect(track.sourceAudio?.format == "FLAC · 16 bit · 44100 Hz")
    #expect(MediaPath.stream(track, lossless: true) == "/api/tracks/5/stream.flac?v=orig")
    #expect(MediaPath.stream(track) == "/api/tracks/5/stream?v=orig")
    #expect(MediaPath.stream(song(5), lossless: true) == "/api/tracks/5/stream?v=video5")
}

@Test func aRadioGoesOnWhereItWas() {
    func check(_ start: (tracks: [Track], index: Int), _ ids: [Int], _ index: Int, _ why: Comment) {
        #expect(start.tracks.map(\.id) == ids && start.index == index, why)
    }
    let new = radio([entry(2), entry(3, "waiting"), entry(4, "loading", known: false)])
    check(new.goOn(), [1, 2], 0, "begins with its song and what is ready")
    #expect(new.songs.map(\.youtubeId) == ["video1", "video2", "video3", "video4"])
    check(radio([entry(2, result: "heard"), entry(3, "waiting"), entry(4)]).goOn(), [1, 2, 4], 2, "the one that is ready first")
    check(radio([entry(2, result: "skipped"), entry(3, "waiting")]).goOn(), [1, 2, 3], 2, "else the one that waits")
    check(radio([entry(2, result: "heard")]).goOn(), [1], 0, "all heard: new ones follow the first")
    check(radio([entry(2), entry(3, "waiting"), entry(4, "waiting")]).startAt(song(3)), [1, 2, 3], 2, "the picked one")
    check(radio([entry(2)], seed: nil).goOn(), [2], 0, "its song is gone")
    #expect(radio([], seed: nil).goOn().tracks.isEmpty)
}

@Test func aRadioOfAnOlderServerHasNoMoods() throws {
    let json = #"{"seed_track_id":1,"title":"Song","artist":"Band","starting":false,"entries":[]"#
    let old = try Json.decode(Radio.self, from: Data((json + "}").utf8))
    #expect(old.hasMoods == nil && old.renewing == nil)
    let new = try Json.decode(Radio.self, from: Data((json + #","has_moods":true,"mood":"sadder","renewing":true}"#).utf8))
    #expect(new.hasMoods == true && new.renewing == true)
    #expect(Radio.moods.contains(new.mood ?? ""))
}

@Test func parsesEventsInAnyPieces() {
    let text = "id: likes:3\nevent: changed\ndata: {\"topic\":\"likes\"}\n\n: ping\r\n\r\nevent: ping\r\ndata: {}\r\n\r\ndata: a\ndata: ü\n\n"
    for size in 1...7 {
        var parser = EventParser()
        let bytes = Array(text.utf8)
        let events = stride(from: 0, to: bytes.count, by: size).flatMap {
            parser.feed(bytes[$0..<min($0 + size, bytes.count)])
        }
        #expect(
            events == [
                ServerEvent(type: "changed", data: "{\"topic\":\"likes\"}", id: "likes:3"),
                ServerEvent(type: "ping", data: "{}", id: "likes:3"),
                ServerEvent(type: "message", data: "a\nü", id: "likes:3"),
            ])
    }
}

@Test func versionsTellWhatWasMissed() throws {
    var versions = KnownVersions()
    #expect(versions.sync(epoch: "a", versions: ["likes": 1, "spotify_imports": 0]) == [])
    versions.see("likes:2")
    #expect(versions.sync(epoch: "a", versions: ["likes": 2, "spotify_imports": 1]) == ["spotify_imports"])
    #expect(versions.isCurrent(AliveAnswer(epoch: "a", seq: 0, versions: ["likes": 2])))
    #expect(!versions.isCurrent(AliveAnswer(epoch: "a", seq: 0, versions: ["likes": 3])))
    #expect(versions.sync(epoch: "b", versions: [:]) == nil)
    let answer = try Json.decode(
        AliveAnswer.self, from: Data(#"{"epoch":"b","seq":1,"versions":{"spotify_imports":4}}"#.utf8))
    #expect(answer.versions == ["spotify_imports": 4])
}

@Test func serverAddresses() {
    #expect(API.serverURL(from: " music.example.ts.net ")?.absoluteString == "https://music.example.ts.net")
    #expect(API.serverURL(from: "http://10.0.0.2:8000/login?x=1")?.absoluteString == "http://10.0.0.2:8000")
    #expect(API.serverURL(from: "") == nil)
    #expect(API.serverURL(from: "ftp://example.com") == nil)
}

@Test func colorsAreReadableWithEveryHue() {
    for dark in [true, false] {
        for tint in [0.0, 0.5, 1.0] {
            for hue in stride(from: 0.0, to: 360, by: 5) {
                let palette = Palette(hue: hue, tint: tint, dark: dark)
                let pairs: [(ColorRole, ColorRole)] = [
                    (.text, .canvas), (.text, .surface), (.text, .raised), (.muted, .canvas), (.muted, .surface),
                    (.muted, .raised), (.accent, .canvas), (.onAccent, .accent), (.text, .hero),
                ]
                for (front, back) in pairs {
                    #expect(palette.rgb(front).contrast(to: palette.rgb(back)) >= 4.5, "\(front) on \(back), hue \(hue)")
                }
            }
        }
    }
}

@Test func knownColor() {
    let white = RGB(lightness: 1, chroma: 0, hue: 0)
    #expect(abs(white.red - 1) < 0.001 && abs(white.green - 1) < 0.001 && abs(white.blue - 1) < 0.001)
    let palette = Palette(setting: "cover", cover: CoverColor(hue: 30, saturation: 0.5), dark: true)
    #expect(palette.hue == 30 && palette.tint == 0.5)
    #expect(Palette(setting: "honey", cover: CoverColor(hue: 30, saturation: 0.5), dark: true).hue == 85)
}

@Test func playsCountOnce() {
    var counter = PlayCounter()
    counter.start(track(1, seconds: 20))
    #expect(counter.advance(toMs: 1000) == nil)
    #expect(counter.advance(toMs: 9000) == nil, "a jump does not count")
    var plays: [Play] = []
    for ms in stride(from: 9500, through: 20000, by: 500) { counter.advance(toMs: ms).map { plays.append($0) } }
    #expect(plays == [Play(trackId: 1, playedMs: 10000)])
    counter.start(track(1, seconds: 20), takenOverAt: 12000)
    #expect(counter.advance(toMs: 13000) == nil, "counted on the other device")
}

@Test func sorting() {
    func entry(_ id: Int, _ title: String, _ artist: String, _ album: String?, _ seconds: Int?, _ day: Int) -> PlaylistEntry {
        let album = album.map { AlbumRef(id: 1, title: $0) }
        return PlaylistEntry(
            track: Track(id: id, youtubeId: "\(id)", title: title, artist: ArtistRef(id: 1, name: artist), album: album, durationS: seconds),
            addedAt: "2026-12-0\(day)T10:00:00Z")
    }
    let entries = [
        entry(1, "Track 10", "beta", "Zoo", 200, 3), entry(2, "track 2", "Alpha", nil, nil, 1),
        entry(3, "Äther", "Beta", "Ark", 100, 2), entry(4, "Zebra", "alpha", "Ark", 300, 4),
    ]
    func ids(_ key: SortKey, ascending: Bool? = nil) -> [Int] {
        var choice = SortChoice(key)
        if let ascending { choice.ascending = ascending }
        return choice.sorted(entries).map(\.id)
    }
    #expect(ids(.custom) == [1, 2, 3, 4])
    #expect(ids(.added) == [4, 1, 3, 2], "the newest first")
    #expect(ids(.added, ascending: true) == [2, 3, 1, 4])
    #expect(ids(.title) == [3, 2, 1, 4], "2 before 10")
    #expect(ids(.artist) == [2, 4, 3, 1], "then by title")
    #expect(ids(.artist, ascending: false) == [3, 1, 2, 4])
    #expect(ids(.album) == [3, 4, 1, 2] && ids(.album, ascending: false) == [1, 3, 4, 2], "without one last")
    #expect(ids(.duration) == [3, 1, 4, 2] && ids(.duration, ascending: false) == [4, 1, 3, 2])
    let liked = entries.map(\.track)
    #expect(SortChoice(.added).sorted(liked: liked).map(\.id) == [1, 2, 3, 4])
    #expect(SortChoice("added asc", keys: [.added, .title]).sorted(liked: liked).map(\.id) == [4, 3, 2, 1])

    let keys: [SortKey] = [.custom, .title]
    var choice = SortChoice(.title)
    choice.ascending = false
    #expect(SortChoice(choice.description, keys: keys) == choice)
    #expect(SortChoice("", keys: keys) == SortChoice(.custom) && SortChoice("album asc", keys: keys).key == .custom)
}

@Test func sortingPlaylists() {
    func list(_ id: Int, _ name: String, played: String?) -> Playlist {
        Playlist(
            id: id, name: name, description: "", visibility: "private", owner: UserRef(id: 1, username: "ada"), trackCount: 0,
            durationS: 0, coverYoutubeIds: [], hasCustomCover: false, followed: false, isOwner: true, canAdd: true, canReorder: true,
            createdAt: "2026-01-0\(id)T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z", lastPlayedAt: played)
    }
    let lists = [
        list(1, "Rock", played: nil), list(2, "Chill", played: "2026-02-01T00:00:00Z"), list(3, "Jazz", played: nil),
        list(4, "Techno", played: "2026-02-02T00:00:00Z"),
    ]
    #expect(SortChoice(.played).sorted(lists).map(\.id) == [4, 2, 1, 3], "never heard ones last")
    #expect(SortChoice("played asc", keys: [.updated, .played]).sorted(lists).map(\.id) == [2, 4, 1, 3])
    #expect(SortChoice(.created).sorted(lists).map(\.id) == [4, 3, 2, 1])
}

@Test func offlinePlan() {
    var plan = OfflinePlan(userId: 1)
    plan.set(OfflineSource(id: OfflineSource.liked, name: "Liked", tracks: [track(1), track(2, ready: false)]))
    plan.set(OfflineSource(id: OfflineSource.playlist(7), name: "Mix", tracks: [track(1), track(3)]))
    #expect(plan.wanted.map(\.id) == [1, 3])
    #expect(plan.missing(stored: ["yt1", "yt9"]).map(\.id) == [3])
    #expect(plan.unwanted(stored: ["yt1", "yt9"]) == ["yt9"])
    plan.remove(OfflineSource.liked)
    #expect(plan.wanted.map(\.id) == [1, 3])
}

@Test @MainActor func queuedTracksStandApart() {
    let model = PlayerModel()
    let rules = QueueRules()
    var state = PlayState()
    rules.playContext(&state, tracks: (1...3).map { track($0) }, index: 0, context: PlayerContext())
    rules.addToQueue(&state, tracks: [track(8), track(9)])
    model.state = state
    #expect(model.upcoming.map(\.id) == [8, 9, 2, 3] && model.upcomingQueued == 2)
    rules.clearUpcoming(&state, .queued)
    model.state = state
    #expect(model.upcoming.map(\.id) == [2, 3] && model.upcomingQueued == 0)
    model.state = PlayState()
    #expect(model.upcomingQueued == 0)
}

@Test func playBeginsWithAnyPlayableTrackWhenShuffleIsOn() {
    let rules = QueueRules(random: { 0.5 })
    let tracks = [track(1, ready: false), track(2), track(3), track(4)]
    var state = PlayState()
    #expect(rules.first(state, of: tracks) == 0)
    state.shuffle = true
    #expect(rules.first(state, of: tracks) == 2)
    #expect(rules.first(state, of: []) == 0)
}

@Test func aLongListIsShuffledAsAWhole() {
    var state = PlayState()
    state.shuffle = true
    QueueRules().playContext(&state, tracks: (1...3000).map { track($0) }, index: 1500, context: PlayerContext())
    let ids = state.queue.map(\.id)
    #expect(state.current?.id == 1501 && ids.count == 1000)
    #expect(ids.contains { $0 > 2500 } && ids.contains { $0 < 500 })
    #expect(state.originalQueue?.map(\.id) == ids.sorted())
}

@Test func withoutConnectionOnlyDownloadedTracksPlay() {
    let rules = QueueRules(online: false, isPlayable: { [1, 4].contains($0.id) })
    var state = PlayState()
    rules.playContext(&state, tracks: (1...4).map { track($0) }, index: 1, context: PlayerContext())
    #expect(state.queue.map(\.id) == [1, 4])
    state.queue = (1...4).map { track($0) }
    state.index = 0
    rules.ended(&state)
    #expect(state.index == 3)
}

@Test func backOnlyToDownloadedTracks() {
    let rules = QueueRules(online: false, isPlayable: { [1, 4].contains($0.id) })
    var state = PlayState()
    state.queue = (1...4).map { track($0) }
    state.index = 3
    rules.previous(&state)
    #expect(state.index == 0)
    rules.previous(&state)
    #expect(state.index == 0)
}

/// Answers like a server, or like none.
private final class FakeTransport: PlayerTransport, @unchecked Sendable {
    var error: APIError?
    var answers: [String: String] = [:]
    var sent: [(path: String, body: String)] = []

    func send(_ method: String, _ path: String, body: Data?) async throws -> Data {
        if let error { throw error }
        sent.append((path, body.map { String(decoding: $0, as: UTF8.self) } ?? ""))
        return Data((answers[path] ?? "").utf8)
    }
}

@Test @MainActor func playsWithoutConnectionArriveLater() async {
    let transport = FakeTransport()
    var saved: [WaitingPlay] = []
    var time = Date(timeIntervalSince1970: 1_000_000)
    let outbox = PlayOutbox(transport: transport, now: { time }, save: { saved = $0 })
    transport.error = .offlineMode
    await outbox.send(Play(trackId: 7, playedMs: 30000))
    time += 60
    await outbox.send(Play(trackId: 8, playedMs: 30000), from: PlayerContext(type: "liked"))
    await outbox.sendWaiting()
    #expect(saved.map(\.trackId) == [7, 8])
    #expect(saved[0].playedAt == "1970-01-12T13:46:40.000Z")

    // After a new start of the app.
    let again = PlayOutbox(transport: transport, waiting: saved, save: { saved = $0 })
    transport.error = nil
    await again.sendWaiting()
    #expect(transport.sent.map(\.path) == ["/api/history/batch"])
    #expect(transport.sent[0].body.contains("\"played_at\""))
    #expect(transport.sent[0].body.components(separatedBy: "\"context\"").count == 2)
    #expect(transport.sent[0].body.contains("\"type\":\"liked\""))
    #expect(saved.isEmpty)
    transport.error = APIError(status: 404, code: "track_not_found")
    await again.send(Play(trackId: 9, playedMs: 30000))
    #expect(again.waiting.isEmpty)
}

@Test func libraryOfTheDownloads() throws {
    func song(_ id: Int, _ title: String, album: Int?) -> Track {
        Track(
            id: id, youtubeId: "yt\(id)", title: title, artist: ArtistRef(id: album ?? 9, name: album == nil ? "Beyoncé" : "Queen"),
            album: album.map { AlbumRef(id: $0, title: "Opera") }, durationS: 100)
    }
    let detail = AlbumDetail(
        id: 5, title: "Opera", year: 1975, artist: ArtistRef(id: 5, name: "Queen"), coverYoutubeId: nil,
        tracks: [song(1, "Rhapsody", album: 5), song(2, "Not here", album: 5)], durationS: 200)
    var plan = OfflinePlan(userId: 1)
    plan.set(OfflineSource(detail))
    plan.set(OfflineSource(track: song(3, "Halo", album: nil)))
    plan.set(OfflineSource(track: song(4, "Under Pressure", album: 6)))
    let library = OfflineLibrary(plan: plan, stored: ["yt1", "yt3", "yt4"])

    func read<T: Decodable>(_ path: String, last: String? = nil, as type: T.Type = T.self) throws -> T {
        try Json.decode(T.self, from: try #require(library.answer(path, last: last.map { Data($0.utf8) })))
    }
    #expect(try read("/api/tracks?sort=title&limit=2", as: Page<Track>.self).items.map(\.id) == [3, 1])
    let second: Page<Track> = try read("/api/tracks?sort=title&limit=2&cursor=2")
    #expect(second.items.map(\.id) == [4] && second.nextCursor == nil)
    #expect(try read("/api/albums/5", as: AlbumDetail.self) == detail)
    #expect(try read("/api/albums?sort=title", as: [Album].self).map(\.id).sorted() == [5, 6])
    #expect(try read("/api/artists/9", as: ArtistDetail.self).tracks.map(\.id) == [3])
    #expect(try read("/api/search?q=beyonce%20halo&limit=8", as: SearchResult.self).tracks.map(\.id) == [3])
    #expect(try read("/api/home", as: HomeData.self).recentlyAdded.count == 3)
    let album = Album(id: 5, title: "Opera", artist: ArtistRef(id: 5, name: "Queen"), trackCount: 2)
    let elsewhere = Album(id: 77, title: "Elsewhere", artist: ArtistRef(id: 77, name: "Nobody"), trackCount: 2)
    let (halo, missing) = (song(3, "Halo", album: nil), song(2, "Not here", album: 5))
    let last = HomeData(
        recent: [
            RecentItem(type: "album", album: elsewhere), RecentItem(type: "album", album: album), RecentItem(type: "liked"),
            RecentItem(type: "track", track: missing), RecentItem(type: "track", track: halo),
            RecentItem(type: "radio", radio: RadioRef(seedTrackId: 3, seed: halo)),
        ],
        recentArtists: [RecentArtist(id: 9, name: "Beyoncé"), RecentArtist(id: 77, name: "Nobody")],
        similar: [SimilarRow(seed: missing, tracks: [missing, halo]), SimilarRow(seed: halo, tracks: [missing])],
        albums: [elsewhere, album], radioSongs: [halo])
    let home = try read("/api/home", last: String(decoding: try Json.encode(last), as: UTF8.self), as: HomeData.self)
    #expect(home.recent.map(\.id) == ["album-5", "track-3"])
    #expect(home.recentArtists.map(\.id) == [9])
    #expect(home.similar.map { $0.tracks.map(\.id) } == [[3]])
    #expect(home.albums == [album] && home.radioSongs.isEmpty)
    #expect(try read("/api/likes", last: "[]", as: [Track].self).isEmpty)
    #expect(library.answer("/api/likes", last: nil) == nil)
    #expect(library.answer("/api/party/users", last: nil) == nil)
}

@Test func sourcesAskForWhatTheyAre() async throws {
    let transport = FakeTransport()
    let json = String(decoding: try Json.encode(Page(items: [track(3)], nextCursor: nil)), as: UTF8.self)
    transport.answers["/api/tracks?ids=3"] = json
    transport.answers["/api/tracks?ids=4"] = "{\"items\": []}"
    #expect(try await OfflineSource(track: track(3)).refreshed(from: transport).name == "Track 3")
    #expect(try await OfflineSource(track: track(4)).refreshed(from: transport).tracks.isEmpty)
}

@Test @MainActor func offlineModeAsksNobody() async {
    var probes = 0
    let connectivity = Connectivity(retry: .milliseconds(5)) { await MainActor.run { probes += 1 }; return true }
    var changes: [Bool] = []
    connectivity.onChange { changes.append($0) }
    connectivity.setOfflineMode(true)
    #expect(await connectivity.check() == false)
    try? await Task.sleep(for: .milliseconds(30))
    #expect(probes == 0 && !connectivity.online)
    connectivity.setOfflineMode(false)
    #expect(await connectivity.check())
    #expect(changes == [false, true])

    let api = API(server: URL(string: "http://127.0.0.1:9")!, token: nil, clientId: "x", gate: NetworkGate(closed: true))
    await #expect(throws: APIError.offlineMode) { try await api.send("GET", "/api/health") }
}

@Test func partyTracksOverlap() throws {
    let next = PartyTimeline.Item(entryId: 2, track: .placeholder(2))
    var line = PartyTimeline(
        item: .init(entryId: 1, track: .placeholder(1)), durationMs: 60_000, playing: true, startAtMs: 1000, next: next)
    #expect(line.following?.startAtMs == 61_000)
    #expect(line.gains(afterMs: 0) == (1, 1))
    line.overlapMs = 6000
    let following = try #require(line.following)
    #expect(following.startAtMs == 55_000 && following.item == next)
    // The server repeats the old track: right as long as it still means the same next one.
    #expect(line.leads(to: following))
    var other = line
    other.overlapMs = 0
    #expect(!other.leads(to: following))
    let middle = line.gains(afterMs: 3000)
    #expect(abs(middle.outgoing - middle.incoming) < 0.001 && abs(middle.incoming - 0.7071) < 0.001)
    #expect(line.gains(afterMs: -500) == (1, 0) && line.gains(afterMs: 9000).incoming == 1)
}

@Test func aTrackShowsItsOwnCoverThatOfItsAudioOrNone() {
    func track(coverId: String?, hasCover: Bool) -> Track {
        Track(id: 1, youtubeId: "audio000001", title: "T", artist: ArtistRef(id: 1, name: "A"), coverId: coverId, hasCover: hasCover)
    }
    #expect(track(coverId: "chosen00001", hasCover: true).cover == "chosen00001")
    #expect(track(coverId: nil, hasCover: false).cover == nil)
    // Stored before covers had an id, or from an older server.
    #expect(track(coverId: nil, hasCover: true).cover == "audio000001")
}

@Test func linksOfYouTubeMusic() {
    let channel = "UC" + String(repeating: "a", count: 22)
    #expect(MusicLink("https://music.youtube.com/channel/\(channel)?si=x") == .artist(channel))
    #expect(MusicLink("https://music.youtube.com/browse/\(channel)") == .artist(channel))
    #expect(MusicLink("https://music.youtube.com/browse/MPREb_a-1") == .album("MPREb_a-1"))
    #expect(MusicLink("https://music.youtube.com/watch?v=abc") == nil)
    #expect(MusicLink("https://www.youtube.com/channel/\(channel)") == nil)
}

@Test func anImportTakesTheAlbumsFirst() {
    func release(_ id: String, _ kind: String) -> YtMusicRelease {
        YtMusicRelease(browseId: id, title: id, artists: [], kind: kind)
    }
    let artist = YtMusicArtist(
        channelId: "UC", name: "A", releases: [release("s", "single"), release("a", "album"), release("b", "album")],
        maxImportReleases: 2)
    #expect(artist.groups.map(\.kind) == ["album", "single"])
    #expect(artist.preselected == ["a", "b"])
    var later = artist
    later.releases[1].imported = "all"
    later.releases[2].imported = "some"
    #expect(later.preselected == ["b", "s"] && !later.isComplete)
    for index in later.releases.indices { later.releases[index].imported = "all" }
    #expect(later.preselected.isEmpty && later.isComplete)
}

/// The login and the last session are stored on the device: an update of the app must still read what an older one wrote.
@Test func readsWhatOlderVersionsStored() throws {
    let me = #"{"id":1,"username":"a","role":"user","theme":"dark","color":"cover","normalize_volume":true}"#
    #expect(try Json.decode(Me.self, from: Data(me.utf8)).importPrivate == nil)
    var track = Track(id: 1, youtubeId: "a", title: "A", artist: ArtistRef(id: 1, name: "A"))
    #expect(try Json.decode(Track.self, from: Json.encode(track)).isPrivate == false)
    track.private = true
    #expect(try Json.decode(Track.self, from: Json.encode(track)).isPrivate)
}

@Test func crossfadeOfTheOwnMusic() {
    #expect(Crossfade.length(seconds: 5, durationMs: 200_000, nextDurationMs: 180_000) == 5000)
    // Short tracks are still heard.
    #expect(Crossfade.length(seconds: 12, durationMs: 200_000, nextDurationMs: 9000) == 3000)
    #expect(Crossfade.length(seconds: 5, durationMs: 200_000, nextDurationMs: 0) == 5000)
    #expect(Crossfade.length(seconds: 0, durationMs: 200_000, nextDurationMs: 180_000) == 0)
    #expect(Crossfade.length(seconds: 5, durationMs: 0, nextDurationMs: 180_000) == 0)
    let (outgoing, incoming) = Crossfade.gains(0.5)
    #expect(abs(outgoing * outgoing + incoming * incoming - 1) < 0.0001)
    #expect(Crossfade.gains(-1).outgoing == 1)
    #expect(Crossfade.gains(2).incoming == 1)
}

@Test func videosOfYouTubeAreImportedLikeSongs() throws {
    let answer = #"[{"youtube_id":"abc","title":"Live","channel":"Band","duration_s":90,"thumbnail_url":null,"existing_track_id":3}]"#
    let song = try Json.decode([YoutubeVideo].self, from: Data(answer.utf8))[0].song
    #expect(song.artists == ["Band"] && song.durationS == 90 && song.existingTrackId == 3)
    #expect(song.link == "https://www.youtube.com/watch?v=abc")
}

@Test func songsOfSoundCloudAreImportedFromTheirLink() throws {
    let answer = #"[{"url":"https://soundcloud.com/a/b","title":"Set","channel":"DJ","duration_s":90,"thumbnail_url":null,"existing_track_id":null}]"#
    let song = try Json.decode([SoundcloudTrack].self, from: Data(answer.utf8))[0].song
    #expect(song.artists == ["DJ"] && song.durationS == 90 && song.existingTrackId == nil)
    #expect(song.youtubeId == nil && song.link == "https://soundcloud.com/a/b")
}
