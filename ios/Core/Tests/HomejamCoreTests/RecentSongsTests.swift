import Foundation
import Testing

@testable import HomejamCore

@MainActor struct RecentSongsTests {
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent("recent-\(UUID().uuidString)")

    private func songs(maxBytes: Int = 1000, load: (@Sendable (Track) async throws -> URL)? = nil) -> RecentSongs {
        RecentSongs(
            folder: folder, maxBytes: maxBytes,
            load: load ?? { track in
                let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                try Data(repeating: 1, count: track.durationS ?? 0).write(to: file)
                return file
            })
    }

    /// Asks like the player, until the song is here or cannot be loaded.
    private func wait(_ songs: RecentSongs, for track: Track) async throws -> URL? {
        for _ in 0..<500 {
            if let file = songs.file(track.youtubeId) { return file }
            if !songs.fetch(track) { return nil }
            try await Task.sleep(for: .milliseconds(10))
        }
        return nil
    }

    @Test func keepsWhatWasHeardLast() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let songs = songs()
        for id in 1...3 {
            #expect(try await wait(songs, for: track(id, seconds: 300)) != nil)
            try await Task.sleep(for: .milliseconds(20))
        }
        // Heard again, so the second one is the oldest now.
        #expect(songs.file("yt1") != nil)
        try await Task.sleep(for: .milliseconds(20))
        #expect(try await wait(songs, for: track(4, seconds: 300)) != nil)
        #expect(songs.file("yt2") == nil)
        #expect(songs.file("yt1") != nil && songs.file("yt3") != nil && songs.file("yt4") != nil)
        #expect(songs.remove("yt1") && !songs.remove("yt1"))
        songs.clear()
        #expect(songs.file("yt4") == nil)
    }

    @Test func aSongLargerThanTheLimitStaysUntilTheNext() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let songs = songs()
        #expect(try await wait(songs, for: track(1, seconds: 5000)) != nil)
        try await Task.sleep(for: .milliseconds(20))
        #expect(try await wait(songs, for: track(2, seconds: 10)) != nil)
        #expect(songs.file("yt1") == nil)
    }

    @Test func aFailedSongIsNotAskedForAgain() async throws {
        let songs = songs { _ in throw APIError.offline }
        #expect(try await wait(songs, for: track(1)) == nil)
        #expect(!songs.fetch(track(1)))
        songs.cancel()
        #expect(songs.fetch(track(1)), "another time it may work")
    }

    @Test func aCancelledSongIsNotKept() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let songs = songs { track in
            // Does not notice that it was cancelled.
            await Task.detached { try? await Task.sleep(for: .milliseconds(50)) }.value
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try Data([1]).write(to: file)
            return file
        }
        #expect(songs.fetch(track(1)))
        songs.cancel()
        #expect(try await wait(songs, for: track(2)) != nil)
        #expect(songs.file("yt1") == nil)
    }
}
