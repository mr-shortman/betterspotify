/// The last answer to every request that fills a page: pages open at once, and also without a connection.
import CryptoKit
import Foundation

@MainActor
final class AnswerCache {
    private var memory: [String: Data] = [:]
    private var folder: URL { Files.folder("answers") }

    private func file(_ path: String) -> URL {
        let name = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
        return folder.appending(path: name)
    }

    subscript(path: String) -> Data? {
        get { memory[path] ?? (try? Data(contentsOf: file(path))) }
        set {
            memory[path] = newValue
            guard let newValue else { return }
            let file = file(path)
            Task.detached(priority: .utility) { try? newValue.write(to: file, options: .atomic) }
        }
    }

    func clear() {
        memory = [:]
        try? FileManager.default.removeItem(at: folder)
    }
}
