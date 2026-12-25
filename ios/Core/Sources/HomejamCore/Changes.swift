/// Changes made without a connection: how they wait and what the pages show meanwhile (port of
/// `frontend/src/offline/changes.ts`). On the JSON of the API, so that every answer can be corrected no matter where it
/// came from. Both run the cases of `shared/change-cases.json`.
///
/// A change is an object with `uid`, `at`, `type` and what belongs to the type. A playlist made here has a negative id
/// until the server gives it one.
import Foundation

public enum JSONValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int.self) {
            self = .int(value)
        } else if let value = try? container.decode(Double.self) {
            self = .double(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .int(let value): try container.encode(value)
        case .double(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    /// The names of the fields stay as they are.
    public init(data: Data) throws { self = try JSONDecoder().decode(JSONValue.self, from: data) }

    /// Something of the API, as the server would send it.
    init(_ value: some Encodable) throws { try self.init(data: Json.encode(value)) }

    public func data() throws -> Data { try JSONEncoder().encode(self) }

    var int: Int? { if case .int(let value) = self { value } else { nil } }
    var string: String? { if case .string(let value) = self { value } else { nil } }
    var array: [JSONValue] { if case .array(let value) = self { value } else { [] } }
    var object: [String: JSONValue]? { if case .object(let value) = self { value } else { nil } }

    subscript(_ name: String) -> JSONValue? { object?[name] }

    func with(_ fields: [String: JSONValue]) -> JSONValue {
        guard let object else { return self }
        return .object(object.merging(fields) { _, new in new })
    }
}

typealias Change = JSONValue

extension JSONValue {
    static func change(_ type: String, playlist: Int? = nil, _ fields: [String: JSONValue] = [:]) -> Change {
        var all = fields
        all["type"] = .string(type)
        if let playlist { all["playlist_id"] = .int(playlist) }
        return .object(all)
    }

    var uid: String? { self["uid"]?.string }
    var type: String? { self["type"]?.string }
    /// Nil for a like.
    var playlistId: Int? { self["playlist_id"]?.int }
    var isLiked: Bool { self["liked"] == .bool(true) }
    var order: [Int] { self["track_ids"]?.array.compactMap(\.int) ?? [] }

    /// The song that a change adds, removes or likes.
    var trackId: Int? {
        switch type {
        case "add", "like": self["track"]?["id"]?.int
        case "remove": self["track_id"]?.int
        default: nil
        }
    }

    /// The song of an entry of a playlist.
    fileprivate var entryTrack: Int? { self["track"]?["id"]?.int }
}

enum Changes {
    /// `change` behind what waits already. What it makes pointless goes.
    static func adding(_ change: Change, to waiting: [Change]) -> [Change] {
        let playlist = change.playlistId
        func isSameSong(_ other: Change) -> Bool {
            (other.type == "add" || other.type == "remove") && other.playlistId == playlist && other.trackId == change.trackId
        }
        switch change.type {
        case "like":
            return waiting.filter { $0.type != "like" || $0.trackId != change.trackId } + [change]
        case "add":
            return waiting.last(where: isSameSong)?.type == "add" ? waiting : waiting + [change]
        case "remove":
            return waiting.filter { !isSameSong($0) } + [change]
        case "order":
            return waiting.filter { $0.type != "order" || $0.playlistId != playlist } + [change]
        case "delete":
            let rest = waiting.filter { $0.playlistId != playlist }
            let unknown = waiting.contains { $0.type == "create" && $0.playlistId == playlist }
            return unknown ? rest : rest + [change]
        default:
            return waiting + [change]
        }
    }

    /// `current` in the order of `wanted`; what others added since stays at the end.
    static func mergedOrder(_ wanted: [Int], _ current: [Int]) -> [Int] {
        let known = Set(wanted)
        let there = Set(current)
        return wanted.filter(there.contains) + current.filter { !known.contains($0) }
    }

    /// What a page shows for `path` when the server answered `answer` and `changes` still wait. Nil: it does not exist.
    static func applied(_ changes: [Change], path: String, to answer: JSONValue?) -> JSONValue? {
        guard !changes.isEmpty, let parts = URLComponents(string: path) else { return answer }
        let names = parts.path.split(separator: "/").map(String.init)
        guard names.count >= 2, names[0] == "api" else { return answer }
        let id = names.count > 2 ? Int(names[2]) : nil
        var result = answer
        if names[1] == "playlists", names.count == 3, let id {
            result = detail(answer, id: id, changes)
        } else if let answer {
            switch (names[1], names.count) {
            case ("likes", 2): result = .array(likedSongs(answer.array, changes))
            case ("playlists", 2):
                let isDiscover = parts.queryItems?.contains { $0.name == "scope" && $0.value == "discover" } == true
                result = .array(playlists(answer.array, changes, complete: !isDiscover))
            case ("tracks", 4) where names[3] == "playlists":
                result = .array(playlists(of: id ?? 0, answer.array, changes))
            case ("home", 2), ("search", 2): result = page(answer, changes, complete: names[1] == "home")
            default: break
            }
        }
        var likes: [Int: Bool] = [:]
        for change in changes where change.type == "like" { change.trackId.map { likes[$0] = change.isLiked } }
        return likes.isEmpty ? result : result.map { withLikes($0, likes) }
    }

    private static func withLikes(_ value: JSONValue, _ likes: [Int: Bool]) -> JSONValue {
        switch value {
        case .array(let items): return .array(items.map { withLikes($0, likes) })
        case .object(let object):
            guard object["youtube_id"] != nil, object["liked"] != nil else {
                return .object(object.mapValues { withLikes($0, likes) })
            }
            guard let liked = object["id"]?.int.flatMap({ likes[$0] }) else { return value }
            return value.with(["liked": .bool(liked)])
        default: return value
        }
    }

    private static func likedSongs(_ songs: [JSONValue], _ changes: [Change]) -> [JSONValue] {
        var result = songs
        for change in changes where change.type == "like" {
            let isKnown = result.contains { $0["id"]?.int == change.trackId }
            if !change.isLiked {
                result.removeAll { $0["id"]?.int == change.trackId }
            } else if !isKnown, let track = change["track"] {
                result.insert(track, at: 0)
            }
        }
        return result
    }

    private static func detail(_ answer: JSONValue?, id: Int, _ changes: [Change]) -> JSONValue? {
        var detail = answer
        for change in changes where change.playlistId == id {
            switch change.type {
            case "delete": return nil
            case "create": detail = change["playlist"]?.with(["entries": .array([])])
            case "edit": detail = detail?.with(change["fields"]?.object ?? [:])
            default: detail = detail.map { withEntries($0, change) }
            }
        }
        return detail
    }

    private static func withEntries(_ detail: JSONValue, _ change: Change) -> JSONValue {
        var entries = detail["entries"]?.array ?? []
        switch change.type {
        case "add":
            if entries.contains(where: { $0.entryTrack == change.trackId }) { return detail }
            entries.append(
                .object([
                    "track": change["track"] ?? .null, "position": .int(entries.count), "added_by": .null,
                    "added_at": change["at"] ?? .string(""), "can_remove": .bool(true),
                ]))
        case "remove":
            entries.removeAll { $0.entryTrack == change.trackId }
        default:
            let byId = Dictionary(entries.map { ($0.entryTrack ?? 0, $0) }, uniquingKeysWith: { first, _ in first })
            entries = mergedOrder(change.order, entries.compactMap(\.entryTrack)).compactMap { byId[$0] }
        }
        return detail.with([
            "entries": .array(entries.enumerated().map { $1.with(["position": .int($0)]) }),
            "track_count": .int(entries.count),
            "duration_s": .int(entries.reduce(0) { $0 + ($1["track"]?["duration_s"]?.int ?? 0) }),
        ])
    }

    /// `complete`: the list has every playlist of the user, so new ones belong into it.
    private static func playlists(_ answer: [JSONValue], _ changes: [Change], complete: Bool) -> [JSONValue] {
        var list = answer
        for change in changes {
            func edit(_ fields: (JSONValue) -> [String: JSONValue]) {
                list = list.map { $0["id"]?.int == change.playlistId ? $0.with(fields($0)) : $0 }
            }
            switch change.type {
            case "create": if complete, let made = change["playlist"] { list.insert(made, at: 0) }
            case "delete": list.removeAll { $0["id"]?.int == change.playlistId }
            case "edit": edit { _ in change["fields"]?.object ?? [:] }
            // Whether the song was in it is not known here; the number may be wrong until there is a connection.
            case "remove": edit { ["track_count": .int(max(0, ($0["track_count"]?.int ?? 0) - 1))] }
            case "add":
                let seconds = change["track"]?["duration_s"]?.int ?? 0
                edit {
                    [
                        "track_count": .int(($0["track_count"]?.int ?? 0) + 1),
                        "duration_s": .int(($0["duration_s"]?.int ?? 0) + seconds),
                    ]
                }
            default: break
            }
        }
        return list
    }

    private static func playlists(of track: Int, _ answer: [JSONValue], _ changes: [Change]) -> [JSONValue] {
        var list = answer
        for change in changes {
            guard let id = change.playlistId else { continue }
            let others = list.filter { $0.playlistId != id }
            if change.type == "delete" || (change.type == "remove" && change.trackId == track) {
                list = others
            } else if change.type == "add", change.trackId == track, others.count == list.count {
                list.append(.object(["playlist_id": .int(id), "can_remove": .bool(true)]))
            }
        }
        return list
    }

    private static func page(_ page: JSONValue, _ changes: [Change], complete: Bool) -> JSONValue {
        var fields: [String: JSONValue] = [:]
        if case .array(let lists)? = page["playlists"] { fields["playlists"] = .array(playlists(lists, changes, complete: complete)) }
        if case .array(let recent)? = page["recent"] {
            let deleted = Set(changes.filter { $0.type == "delete" }.map(\.playlistId))
            fields["recent"] = .array(recent.filter { item in item["playlist"]?["id"]?.int.map { !deleted.contains($0) } ?? true })
        }
        return page.with(fields)
    }
}
