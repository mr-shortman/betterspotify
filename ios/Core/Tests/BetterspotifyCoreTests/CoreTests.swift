import Foundation
import Testing

@testable import BetterspotifyCore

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

@Test func offlinePlan() {
    var plan = OfflinePlan(userId: 1)
    plan.set(OfflineSource(id: OfflineSource.liked, name: "Liked", tracks: [track(1), track(2, ready: false)]))
    plan.set(OfflineSource(id: OfflineSource.playlist(7), name: "Mix", tracks: [track(1), track(3)]))
    #expect(plan.wanted.map(\.id) == [1, 3])
    #expect(plan.missing(stored: ["yt1", "yt9"]).map(\.id) == [3])
    #expect(plan.unwanted(stored: ["yt1", "yt9"]) == ["yt9"])
    #expect(plan.sources[1].path == "/api/playlists/7")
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
