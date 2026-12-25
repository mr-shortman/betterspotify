import Foundation
import Testing
@testable import HomejamCore

/// The web app and the Android app run the same cases, see `changes.test.ts` and `ChangesTest.kt`.
struct ChangeCases: Decodable {
    struct Waiting: Decodable { var why: String, waiting: [JSONValue], change: JSONValue, result: [JSONValue] }
    struct Answer: Decodable { var why: String, changes: [JSONValue], path: String, answer: JSONValue?, expected: JSONValue? }
    struct Order: Decodable { var wanted: [Int], current: [Int], result: [Int] }
    var waiting: [Waiting]
    var answers: [Answer]
    var orders: [Order]

    static let shared: ChangeCases = {
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../shared/change-cases.json")
        return try! JSONDecoder().decode(ChangeCases.self, from: Data(contentsOf: file.standardizedFileURL))
    }()
}

@Test func whatWaits() {
    for row in ChangeCases.shared.waiting {
        #expect(Changes.adding(row.change, to: row.waiting) == row.result, Comment(rawValue: row.why))
    }
}

@Test func whatThePagesShow() {
    for row in ChangeCases.shared.answers {
        #expect(Changes.applied(row.changes, path: row.path, to: row.answer) == row.expected, Comment(rawValue: row.why))
    }
}

@Test func theOrderOfAPlaylistThatOthersChanged() {
    for row in ChangeCases.shared.orders { #expect(Changes.mergedOrder(row.wanted, row.current) == row.result) }
}

private final class FakeServer: PlayerTransport, @unchecked Sendable {
    var sent: [(request: String, body: JSONValue?)] = []
    var answers: [String: Result<String, APIError>] = [:]
    var requests: [String] { sent.map(\.request) }

    func send(_ method: String, _ path: String, body: Data?) async throws -> Data {
        let request = "\(method) \(path)"
        if method != "GET" { sent.append((request, try body.map(JSONValue.init(data:)))) }
        return Data(try (answers[request] ?? .success("")).get().utf8)
    }
}

@MainActor
struct ChangeOutboxTests {
    private final class Device {
        var online = true
        var stored = StoredChanges()
        var refusals: [Int] = []
    }

    private let server = FakeServer()
    private let device = Device()

    /// Like after a new start of the app.
    private func outbox() -> ChangeOutbox {
        let outbox = ChangeOutbox(
            transport: server, me: UserRef(id: 1, username: "ann"), stored: device.stored, isOnline: { device.online },
            save: { device.stored = $0 })
        outbox.onSent = { device.refusals.append($0) }
        return outbox
    }

    private func track(_ id: Int) -> Track {
        Track(id: id, youtubeId: "yt\(id)", title: "Song \(id)", artist: ArtistRef(id: 1, name: "A"))
    }

    private func detail(_ id: Int, _ tracks: [Int]) throws -> String {
        let list = Playlist(
            id: id, name: "Road", description: "", visibility: "private", owner: UserRef(id: 1, username: "ann"), trackCount: 0,
            durationS: 0, coverYoutubeIds: [], hasCustomCover: false, followed: false, isOwner: true, canAdd: true,
            canReorder: true, createdAt: "", updatedAt: "")
        let entries = try tracks.map { JSONValue.object(["track": try JSONValue(track($0)), "position": .int(0), "added_at": .string(""), "can_remove": .bool(true)]) }
        return String(decoding: try JSONValue(list).with(["entries": .array(entries)]).data(), as: UTF8.self)
    }

    @Test func withAConnectionTheyArriveAtOnce() async throws {
        try await outbox().like(track(9), true)
        server.answers["POST /api/playlists/5/tracks"] = .success(#"{"added":0,"skipped":1}"#)
        #expect(try await outbox().add(track(9), to: 5) == false)
        #expect(server.requests == ["PUT /api/likes/9", "POST /api/playlists/5/tracks"])
        #expect(device.stored.isEmpty)
    }

    @Test func withoutOneTheyWaitAlsoThroughANewStart() async throws {
        device.online = false
        let first = outbox()
        try await first.like(track(9), true)
        try await first.add(track(9), to: 5)
        try await first.order(5, [9, 2, 1])
        #expect(server.requests.isEmpty)
        let second = outbox()
        let answer = try #require(second.complete("/api/playlists/5", Data(detail(5, [1, 2]).utf8)))
        let shown = try Json.decode(PlaylistDetail.self, from: answer)
        #expect(shown.tracks.map(\.id) == [9, 2, 1])
        #expect(shown.tracks[0].liked)

        device.online = true
        server.answers["GET /api/playlists/5"] = .success(try detail(5, [1, 2, 9, 4]))
        await second.sendWaiting()
        #expect(
            server.requests == ["PUT /api/likes/9", "POST /api/playlists/5/tracks", "PATCH /api/playlists/5/tracks/order"])
        #expect(server.sent.last?.body?["track_ids"] == .array([9, 2, 1, 4].map(JSONValue.int)))
        #expect(device.refusals == [0])
        #expect(device.stored.isEmpty)
    }

    @Test func aNewPlaylistGetsItsIdLater() async throws {
        device.online = false
        let outbox = outbox()
        let made = try await outbox.create(name: "Mix")
        try await outbox.add(track(1), to: made.id)
        #expect(made.id < 0 && outbox.isLocal("/api/playlists/\(made.id)"))
        let lists = try Json.decode([Playlist].self, from: try #require(outbox.complete("/api/playlists?scope=library", Data("[]".utf8))))
        #expect(lists.map(\.name) == ["Mix"] && lists.map(\.trackCount) == [1])

        device.online = true
        server.answers["POST /api/playlists"] = .success(try detail(77, []))
        await outbox.sendWaiting()
        #expect(server.requests == ["POST /api/playlists", "POST /api/playlists/77/tracks"])
        #expect(server.sent[0].body?["key"]?.string != nil)
        #expect(self.outbox().realPath("/api/playlists/\(made.id)/tracks") == "/api/playlists/77/tracks")
        #expect(self.outbox().realPath("/api/playlists/5") == "/api/playlists/5")
    }

    @Test func whatDoesNotArriveWaitsAndWhatIsRefusedDoesNot() async throws {
        let outbox = outbox()
        server.answers["PUT /api/likes/9"] = .failure(.offline)
        try await outbox.like(track(9), true)
        try await outbox.add(track(9), to: 5)
        try await outbox.delete(6)
        await outbox.sendWaiting()
        #expect(outbox.waiting.count == 3)
        #expect(device.refusals.isEmpty)

        server.answers["PUT /api/likes/9"] = nil
        server.answers["POST /api/playlists/5/tracks"] = .failure(APIError(status: 403, code: "forbidden"))
        server.answers["DELETE /api/playlists/6"] = .failure(APIError(status: 404, code: "playlist_not_found"))
        await outbox.sendWaiting()
        #expect(!outbox.isWaiting)
        #expect(device.refusals == [1])
        await #expect(throws: APIError(status: 403, code: "forbidden")) { try await outbox.add(track(9), to: 5) }
    }
}
