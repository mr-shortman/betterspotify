/// The queue rules shared with the web app and the server.
import Foundation
import Testing

@testable import HomejamCore

struct QueueCase: Decodable, CustomTestStringConvertible {
    struct State: Decodable {
        var queue: [Int]
        var originalQueue: [Int]?
        var queued: [Int]?
        var index: Int
        var shuffle: Bool
        var smartShuffle: Bool?
        var context: PlayerContext?
        var `repeat`: RepeatMode
        var isPlaying: Bool
        var positionMs: Int
    }
    struct Command: Decodable {
        var type: String
        var trackIds: [Int]?
        var index: Int?
        var from: Int?
        var to: Int?
        var on: Bool?
        var smart: Bool?
        var mode: RepeatMode?
        var positionMs: Int?
        var part: QueueRules.Part?
        var context: PlayerContext?
    }
    struct Expected: Decodable {
        var queue: [Int]?
        var originalQueue: [Int]?
        var queued: [Int]?
        var index: Int?
        var shuffle: Bool?
        var smartShuffle: Bool?
        var `repeat`: RepeatMode?
        var isPlaying: Bool?
        var positionMs: Int?
    }
    var name: String
    var state: State
    var command: Command
    var unready: [Int]?
    var random: [Double]?
    var expected: Expected

    var testDescription: String { name }

    static let all: [QueueCase] = {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let data = try! Data(contentsOf: root.appendingPathComponent("shared/queue-cases.json"))
        return try! Json.decode([QueueCase].self, from: data)
    }()
}

func track(_ id: Int, ready: Bool = true, seconds: Int = 180) -> Track {
    Track(
        id: id, youtubeId: "yt\(id)", title: "Track \(id)", artist: ArtistRef(id: 1, name: "Artist"),
        durationS: seconds, status: ready ? "ready" : "pending")
}

@Test(arguments: QueueCase.all)
func queueCase(_ item: QueueCase) {
    let tracks = { (ids: [Int]) in ids.map { track($0, ready: !(item.unready ?? []).contains($0)) } }
    var state = PlayState()
    state.queue = tracks(item.state.queue)
    state.originalQueue = item.state.originalQueue.map(tracks)
    state.queued = item.state.queued ?? []
    state.index = item.state.index
    state.shuffle = item.state.shuffle
    state.smartShuffle = item.state.smartShuffle ?? false
    state.context = item.state.context ?? PlayerContext()
    state.repeat = item.state.repeat
    state.isPlaying = item.state.isPlaying
    state.positionMs = item.state.positionMs
    var random = item.random ?? []
    let rules = QueueRules(random: { random.isEmpty ? 0 : random.removeFirst() })
    let command = item.command
    let added = tracks(command.trackIds ?? [])
    switch command.type {
    case "play_context":
        rules.playContext(&state, tracks: added, index: command.index ?? 0, context: command.context ?? PlayerContext())
    case "play_next": rules.playNext(&state, tracks: added)
    case "add_to_queue": rules.addToQueue(&state, tracks: added)
    case "start_radio":
        rules.startRadio(&state, track: added[0])
        #expect(state.context == PlayerContext(type: "radio", id: added[0].id))
    case "shuffle": rules.setShuffle(&state, command.on != true ? .off : command.smart == true ? .smart : .on)
    case "accept_suggestion": rules.acceptSuggestion(&state, added[0].id, to: command.context ?? PlayerContext())
    case "repeat": state.repeat = command.mode ?? .off
    case "remove": rules.remove(&state, at: command.index ?? -1)
    case "move": rules.move(&state, from: command.from ?? -1, to: command.to ?? -1)
    case "jump": rules.jump(&state, to: command.index ?? -1)
    case "clear": rules.clearUpcoming(&state, command.part ?? .all)
    case "seek": rules.seek(&state, toMs: command.positionMs ?? 0)
    case "play": rules.play(&state)
    case "pause": rules.pause(&state)
    case "next": rules.next(&state)
    case "previous": rules.previous(&state)
    case "ended": rules.ended(&state)
    default: Issue.record("Unknown command \(command.type)")
    }
    let expected = item.expected
    if let queue = expected.queue { #expect(state.queue.map(\.id) == queue) }
    if let original = expected.originalQueue { #expect(state.originalQueue?.map(\.id) == original) }
    if let queued = expected.queued { #expect(state.queued == queued) }
    if let index = expected.index { #expect(state.index == index) }
    if let shuffle = expected.shuffle {
        #expect(state.shuffle == shuffle)
        if !shuffle { #expect(state.originalQueue == nil) }
    }
    if let smart = expected.smartShuffle { #expect(state.smartShuffle == smart) }
    if let mode = expected.repeat { #expect(state.repeat == mode) }
    if let playing = expected.isPlaying { #expect(state.isPlaying == playing) }
    if let position = expected.positionMs { #expect(state.positionMs == position) }
}
