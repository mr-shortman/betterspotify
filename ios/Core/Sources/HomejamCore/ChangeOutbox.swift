/// Likes and changes of playlists: they go to the server at once or, without a connection, as soon as there is one (port
/// of `sendChanges.ts` and `waitingChanges.ts` in `frontend/src/offline`). The server can take each of them twice,
/// because an answer may get lost.
import Foundation

/// What a device keeps of them.
public struct StoredChanges: Codable, Equatable, Sendable {
    var waiting: [JSONValue] = []
    /// The id on the server by the negative one of this device, for pages that still have that one.
    var ids: [String: Int] = [:]
    /// In which order the ids came; the oldest ones are forgotten.
    var made: [String] = []

    public init() {}

    public var isEmpty: Bool { self == StoredChanges() }
}

@MainActor
public final class ChangeOutbox {
    private static let maxIds = 100

    private let transport: PlayerTransport
    private let me: UserRef
    private let isOnline: @MainActor () -> Bool
    private let save: @MainActor (StoredChanges) -> Void
    private let now: @MainActor () -> Date
    /// Something waits now; `sendWaiting` sends it.
    public var onWaiting: @MainActor () -> Void = {}
    /// Something arrived; so many changes were not possible any more.
    public var onSent: @MainActor (_ refused: Int) -> Void = { _ in }
    private var stored: StoredChanges {
        didSet { if stored != oldValue { save(stored) } }
    }
    private var sending = false
    private var underway: String?
    private var lastId: Int

    public init(
        transport: PlayerTransport, me: UserRef, stored: StoredChanges = StoredChanges(),
        isOnline: @escaping @MainActor () -> Bool, now: @escaping @MainActor () -> Date = { Date() },
        save: @escaping @MainActor (StoredChanges) -> Void = { _ in }
    ) {
        self.transport = transport
        self.me = me
        self.stored = stored
        self.isOnline = isOnline
        self.now = now
        self.save = save
        lastId = Int(now().timeIntervalSince1970 * 1000) * 1000
    }

    var waiting: [Change] { stored.waiting }
    public var isWaiting: Bool { !stored.waiting.isEmpty }

    // MARK: What the pages show

    /// The id the server knows, or the one of this device while it has none.
    public func real(_ playlist: Int) -> Int { stored.ids[String(playlist)] ?? playlist }

    private static let local = "/api/playlists/-"

    public func realPath(_ path: String) -> String {
        guard path.hasPrefix(Self.local) else { return path }
        let start = path.index(path.startIndex, offsetBy: Self.local.count - 1)
        let id = path[start...].prefix { $0 == "-" || $0.isNumber }
        guard let known = stored.ids[String(id)] else { return path }
        return "/api/playlists/\(known)" + path[id.endIndex...]
    }

    /// The server cannot answer: it does not know the playlist yet.
    public func isLocal(_ path: String) -> Bool { path.hasPrefix(Self.local) }

    /// `answer` with the changes the server does not know yet; nil when it does not exist.
    public func complete(_ path: String, _ answer: Data?) -> Data? {
        guard isWaiting else { return answer }
        guard let value = Changes.applied(waiting, path: path, to: answer.flatMap { try? JSONValue(data: $0) }) else { return nil }
        return (try? value.data()) ?? answer
    }

    // MARK: Changes

    public func like(_ track: Track, _ liked: Bool) async throws {
        var track = track
        track.liked = liked
        try await submit(.change("like", ["track": JSONValue(track), "liked": .bool(liked)]))
    }

    /// False when the playlist already had the song, as far as the server was there to say it.
    @discardableResult
    public func add(_ track: Track, to playlist: Int) async throws -> Bool {
        let answer = try await submit(.change("add", playlist: real(playlist), ["track": JSONValue(track)]))
        return answer.flatMap { try? Json.decode(AddedTracks.self, from: $0) }?.added != 0
    }

    public func remove(_ track: Int, from playlist: Int) async throws {
        try await submit(.change("remove", playlist: real(playlist), ["track_id": .int(track)]))
    }

    public func order(_ playlist: Int, _ tracks: [Int]) async throws {
        try await submit(.change("order", playlist: real(playlist), ["track_ids": .array(tracks.map(JSONValue.int))]))
    }

    public func edit(_ playlist: Int, name: String, description: String, visibility: String) async throws {
        let fields: [String: JSONValue] = [
            "name": .string(name), "description": .string(description), "visibility": .string(visibility),
        ]
        try await submit(.change("edit", playlist: real(playlist), ["fields": .object(fields)]))
    }

    public func delete(_ playlist: Int) async throws {
        try await submit(.change("delete", playlist: real(playlist)))
    }

    /// Without a connection it is a playlist of this device until the server knows it.
    public func create(name: String, description: String = "", visibility: String = "private") async throws -> Playlist {
        lastId += 1
        let playlist = Playlist(
            id: -lastId, name: name, description: description, visibility: visibility, owner: me, trackCount: 0, durationS: 0,
            coverYoutubeIds: [], hasCustomCover: false, followed: false, isOwner: true, canAdd: true, canReorder: true,
            createdAt: time, updatedAt: time)
        let answer = try await submit(.change("create", playlist: playlist.id, ["playlist": JSONValue(playlist)]))
        return try answer.map { try Json.decode(Playlist.self, from: $0) } ?? playlist
    }

    private var time: String { now().formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }

    /// Returns the answer of the server when it knows the change, nil when the change waits; throws when the server
    /// refuses it.
    @discardableResult
    private func submit(_ content: Change) async throws -> Data? {
        let change = content.with(["uid": .string(randomId()), "at": .string(time)])
        // Behind what waits already: it may be about a playlist that the server does not know yet.
        if isOnline() && !isWaiting {
            do {
                return try await send(change)
            } catch let error as APIError where error.status == 0 {
                // It did not arrive, so it waits.
            }
        }
        wait(change)
        onWaiting()
        return nil
    }

    private func wait(_ change: Change) {
        // The server may be making the playlist at this moment, so it has to hear that it is not wanted any more.
        if let first = waiting.first, first.type == "create", first.uid == underway, change.type == "delete",
            change.playlistId == first.playlistId
        {
            stored.waiting = [first] + Changes.adding(change, to: Array(waiting.dropFirst()))
        } else {
            stored.waiting = Changes.adding(change, to: waiting)
        }
    }

    /// Send what waits, one after the other in the order it was done. What does not arrive goes on waiting.
    public func sendWaiting() async {
        guard !sending else { return }
        sending = true
        var (arrived, refused) = (0, 0)
        while isOnline(), let change = waiting.first {
            underway = change.uid
            do {
                let answer = try await send(change)
                if change.type == "create" {
                    made(change, try Json.decode(Playlist.self, from: answer).id)
                } else {
                    done(change)
                }
            } catch {
                if Self.mayWorkLater(error) { break }
                // It would never get through and block the others.
                done(change)
                if !Self.isGoneAnyway(change, error) { refused += 1 }
            }
            arrived += 1
        }
        underway = nil
        sending = false
        if arrived > 0 { onSent(refused) }
    }

    private func done(_ change: Change) { stored.waiting.removeAll { $0.uid == change.uid } }

    /// Everything else that waits for the playlist means its new id.
    private func made(_ change: Change, _ id: Int) {
        guard let local = change.playlistId else { return }
        var new = stored
        new.waiting = waiting.filter { $0.uid != change.uid }
            .map { $0.playlistId == local ? $0.with(["playlist_id": .int(id)]) : $0 }
        new.ids[String(local)] = id
        new.made.append(String(local))
        while new.made.count > Self.maxIds { new.ids[new.made.removeFirst()] = nil }
        stored = new
    }

    private static func mayWorkLater(_ error: Error) -> Bool {
        guard let error = error as? APIError else { return true }
        // 200: an answer that this app does not understand.
        return error.isTemporary || error.status == 401 || error.status == 429
    }

    /// Whoever takes something away wanted it gone.
    private static func isGoneAnyway(_ change: Change, _ error: Error) -> Bool {
        let takesAway = change.type == "delete" || change.type == "remove" || (change.type == "like" && !change.isLiked)
        return takesAway && (error as? APIError)?.status == 404
    }

    private func send(_ change: Change) async throws -> Data {
        let path = "/api/playlists/\(change.playlistId ?? 0)"
        func trackIds(_ ids: [Int?]) -> JSONValue { .object(["track_ids": .array(ids.compactMap { $0.map(JSONValue.int) })]) }
        switch change.type {
        case "like":
            return try await transport.send(change.isLiked ? "PUT" : "DELETE", "/api/likes/\(change.trackId ?? 0)", body: nil)
        case "create":
            var body: [String: JSONValue] = [:]
            for name in ["name", "description", "visibility"] { body[name] = change["playlist"]?[name] }
            body["key"] = change["uid"]
            return try await transport.send("POST", "/api/playlists", body: JSONValue.object(body).data())
        case "edit": return try await transport.send("PATCH", path, body: change["fields"]?.data())
        case "delete": return try await transport.send("DELETE", path, body: nil)
        case "add": return try await transport.send("POST", "\(path)/tracks", body: trackIds([change.trackId]).data())
        case "remove": return try await transport.send("DELETE", "\(path)/tracks", body: trackIds([change.trackId]).data())
        default:
            let current = try await transport.get(path, as: PlaylistDetail.self).tracks.map(\.id)
            let wanted = Changes.mergedOrder(change.order, current)
            if wanted == current { return Data() }
            return try await transport.send("PATCH", "\(path)/tracks/order", body: trackIds(wanted).data())
        }
    }
}
