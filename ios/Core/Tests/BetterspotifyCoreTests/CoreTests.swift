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
