import Foundation
import Testing

@testable import HomejamCore

private struct Place {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let app: URL
    let folders: SongFolders

    init() throws {
        app = root.appending(path: "app", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: app, withIntermediateDirectories: true)
        folders = SongFolders(app: app)
    }

    func picked(_ name: String) throws -> URL {
        let url = root.appending(path: name, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    @discardableResult func save(_ id: String) throws -> Int? {
        let download = root.appending(path: "download")
        try Data(id.utf8).write(to: download)
        return folders.save(download, as: id)
    }

    func names(_ folder: URL) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? ["missing"]).sorted()
    }
}

@Test func songsMoveToAnotherFolderAndBack() throws {
    let place = try Place()
    #expect(try place.save("one") == 3)
    try place.save("two")
    let own = try SongFolders.create(in: place.picked("Music"))
    place.folders.use(own, earlier: [])
    #expect(place.folders.hasToMove)
    #expect(place.folders.stored() == ["one": 3, "two": 3])

    #expect(try place.folders.move() == [])
    #expect(!place.folders.hasToMove)
    #expect(place.names(own) == ["one.m4a", "two.m4a"])
    #expect(place.names(place.app) == [])
    #expect(place.folders.file("one") == own.appending(path: "one.m4a"))

    place.folders.use(place.app, earlier: [own])
    #expect(try place.folders.move() == [own])
    #expect(place.names(place.app) == ["one.m4a", "two.m4a"])
    #expect(place.names(own) == ["missing"])
    #expect(try String(contentsOf: #require(place.folders.file("two")), encoding: .utf8) == "two")
}

@Test func foldersOfOthersStayAsTheyAre() throws {
    let place = try Place()
    let music = try place.picked("Music")
    let other = try SongFolders.create(in: music)
    try Data("x".utf8).write(to: other.appending(path: "other.m4a"))
    let own = try SongFolders.create(in: music)
    #expect(own.lastPathComponent == "Homejam 2")
    place.folders.use(own, earlier: [])
    try place.save("one")
    try Data("x".utf8).write(to: own.appending(path: "my notes.m4a"))
    #expect(place.folders.stored() == ["one": 3])

    place.folders.use(place.app, earlier: [own])
    #expect(try place.folders.move() == [own])
    #expect(place.names(own) == ["my notes.m4a"])
    #expect(place.names(other) == ["other.m4a"])
}

@Test func theAppKeepsSongsWhileTheFolderIsClosed() throws {
    let place = try Place()
    let music = try place.picked("Music")
    let own = try SongFolders.create(in: music)
    place.folders.use(own, earlier: [])
    try place.save("one")
    let away = place.root.appending(path: "away")
    try FileManager.default.moveItem(at: music, to: away)
    #expect(!place.folders.isReachable)
    #expect(!place.folders.hasToMove)
    #expect(place.folders.stored() == [:])
    #expect(try place.save("two") == 3)
    #expect(place.folders.stored() == ["two": 3])
    #expect(try place.folders.move() == [])

    try FileManager.default.moveItem(at: away, to: music)
    #expect(place.folders.isReachable)
    #expect(place.folders.hasToMove)
    #expect(try place.folders.move() == [])
    #expect(place.names(own) == ["one.m4a", "two.m4a"])

    // The bookmark leads nowhere.
    place.folders.use(nil, earlier: [])
    #expect(!place.folders.isReachable)
    place.folders.delete("two")
    #expect(place.names(own) == ["one.m4a", "two.m4a"])
}
