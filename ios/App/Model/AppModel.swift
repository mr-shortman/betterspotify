/// The login of this app: which server, which user.
import BetterspotifyCore
import Foundation
import Observation
import Security
import UIKit

struct SavedLogin: Codable {
    var server: URL
    var token: String
    var user: Me
}

@MainActor @Observable
final class AppModel {
    private(set) var account: Account?
    /// Whom to log in to: step 1 of the login page finds it, nil asks for it.
    private(set) var server: URL?
    /// Shown on the login page.
    var message: String?

    init() {
        if ProcessInfo.processInfo.arguments.contains("-reset") { Self.reset() }
        server = UserDefaults.standard.string(forKey: "server").flatMap(API.serverURL(from:))
        if let login = Keychain.read() { open(login) }
    }

    func connect(to address: String) async throws {
        server = try await API.findServer(address)
        message = nil
    }

    func askForServer() {
        server = nil
        message = nil
    }

    func login(username: String, password: String) async throws {
        guard let server else { return }
        struct Body: Encodable { var username: String, password: String, deviceName: String }
        let login: Login = try await API(server: server, token: nil, clientId: randomId()).post(
            "/api/auth/app-login",
            Body(username: username, password: password, deviceName: "betterspotify, \(UIDevice.current.model)"))
        let saved = SavedLogin(server: server, token: login.token, user: login.user)
        Keychain.write(saved)
        let last = UserDefaults.standard.string(forKey: "server")
        if last != nil && last != server.absoluteString { Files.forgetServer() }
        UserDefaults.standard.set(server.absoluteString, forKey: "server")
        message = nil
        open(saved)
        account?.appeared()
    }

    func logout() async {
        guard let account else { return }
        try? await account.api.run("POST", "/api/auth/logout")
        close()
    }

    /// Back to step 1 of the login page. The old server may be gone, so nobody waits for it.
    func changeServer() {
        guard let api = account?.api else { return }
        close()
        askForServer()
        Task { try? await api.run("POST", "/api/auth/logout") }
    }

    private func open(_ login: SavedLogin) {
        server = login.server
        account = Account(login: login) { [weak self] in
            self?.message = String(localized: "You were logged out. Please log in again.")
            self?.close()
        }
    }

    private func close() {
        account?.close()
        account = nil
        // Whoever logs in next needs the server.
        UserDefaults.standard.removeObject(forKey: Account.offlineModeKey)
        Keychain.delete()
    }

    /// A clean start for the UI tests.
    private static func reset() {
        Keychain.delete()
        UserDefaults.standard.removePersistentDomain(forName: Bundle.main.bundleIdentifier!)
        try? FileManager.default.removeItem(at: Files.root)
    }
}

/// The token gives full access to the account, so it lives in the keychain.
enum Keychain {
    private static let query: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword, kSecAttrService: "app.betterspotify.login",
    ]

    static func read() -> SavedLogin? {
        var query = query
        query[kSecReturnData] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else {
            return nil
        }
        return try? JSONDecoder().decode(SavedLogin.self, from: data)
    }

    static func write(_ login: SavedLogin) {
        guard let data = try? JSONEncoder().encode(login) else { return }
        delete()
        var query = query
        query[kSecValueData] = data
        // Music goes on, and downloads finish, while the phone is locked.
        query[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(query as CFDictionary, nil)
    }

    static func delete() {
        SecItemDelete(query as CFDictionary)
    }
}

enum Files {
    /// Everything this app stores; not in the backup, because the server has it all.
    static let root: URL = {
        var url = URL.applicationSupportDirectory.appending(path: "betterspotify")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        return url
    }()

    /// Ids of users, tracks and playlists mean something else on another server.
    static func forgetServer() {
        for name in ["downloads.json", "sessions"] {
            try? FileManager.default.removeItem(at: root.appending(path: name))
        }
    }

    static func folder(_ name: String) -> URL {
        let url = root.appending(path: name)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}
