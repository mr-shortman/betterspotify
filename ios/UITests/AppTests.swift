/// Uses the app like a person, against `ios/ci/demo_server.py` on port 8000, and takes the pictures of `ios/screenshots`.
import XCTest

@MainActor
final class AppTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = true
        app = XCUIApplication()
        XCUIDevice.shared.appearance = .dark
    }

    private func launch(reset: Bool = true, _ more: [String] = []) {
        app.launchArguments = (reset ? ["-reset"] : []) + more
        app.launch()
    }

    private func logIn(password: String = "demodemo") {
        type("server", "http://localhost:8000")
        type("username", "demo")
        type("password", password)
        app.buttons["login"].tap()
        if password == "demodemo" { refuseToSavePassword() }
    }

    /// iOS asks a moment after the login and covers the app with it.
    private func refuseToSavePassword() {
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let end = Date().addingTimeInterval(8)
        while Date() < end {
            for name in ["Not Now", "Nicht jetzt", "Jetzt nicht"] {
                for button in [app.buttons[name], system.buttons[name]] where button.exists {
                    button.tap()
                    return
                }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        }
    }

    private func type(_ id: String, _ text: String) {
        let field = app.descendants(matching: .any)[id].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 20), "field \(id)")
        field.tap()
        field.typeText(text)
    }

    private func picture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func tap(_ id: String, timeout: TimeInterval = 10, line: UInt = #line) {
        let element = app.descendants(matching: .any)[id].firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: timeout), "\(id) is missing", line: line)
        if element.exists { element.tap() }
    }

    private func wait(_ what: String, timeout: TimeInterval = 10, line: UInt = #line, _ done: () -> Bool) {
        let end = Date().addingTimeInterval(timeout)
        while !done() && Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.2)) }
        XCTAssertTrue(done(), what, line: line)
    }

    private var title: String { app.staticTexts["player-title"].label }

    /// Asks the server what it knows, as another device would.
    private func session() async throws -> [String: Any] {
        func json(_ request: URLRequest) async throws -> [String: Any] {
            let (data, _) = try await URLSession.shared.data(for: request)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        var login = URLRequest(url: URL(string: "http://localhost:8000/api/auth/app-login")!)
        login.httpMethod = "POST"
        login.setValue("application/json", forHTTPHeaderField: "Content-Type")
        login.httpBody = Data(#"{"username":"demo","password":"demodemo","device_name":"UI test"}"#.utf8)
        let answer = try await json(login)
        let token = try XCTUnwrap(answer["token"] as? String)
        var request = URLRequest(url: URL(string: "http://localhost:8000/api/player")!)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return try await json(request)
    }

    func test1Login() {
        launch()
        logIn(password: "wrong password")
        XCTAssertTrue(app.staticTexts["message"].waitForExistence(timeout: 10))
        picture("01-login")
        let field = app.secureTextFields["password"]
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20) + "demodemo")
        app.buttons["login"].tap()
        refuseToSavePassword()
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 15))
    }

    func test2Playing() async throws {
        launch()
        logIn()
        tap("Glass Harbor", timeout: 20)
        tap("mini-player")
        wait("player") { self.app.staticTexts["player-title"].exists }
        sleep(4)
        picture("02-player")
        var state = try await session()
        XCTAssertEqual(state["is_playing"] as? Bool, true)
        XCTAssertEqual((state["active"] as? [String: Any])?["type"] as? String, "phone")
        XCTAssertGreaterThan(state["position_ms"] as? Int ?? 0, 1500, "the sound moves")

        let first = title
        tap("player-next")
        wait("another track") { self.title != first }
        // To the end of the track: the next one starts by itself.
        let second = title
        app.descendants(matching: .any)["scrubber"].firstMatch
            .coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.3)).tap()
        wait("goes on by itself", timeout: 15) { self.title != second && !self.title.isEmpty }

        tap("queue")
        sleep(1)
        picture("03-queue")
        app.buttons["Done"].firstMatch.tap()
        tap("devices")
        sleep(2)
        picture("04-devices")
        app.buttons["Done"].firstMatch.tap()

        // In the background the music goes on, and the server knows it.
        XCUIDevice.shared.press(.home)
        sleep(14)
        state = try await session()
        XCTAssertEqual(state["is_playing"] as? Bool, true, "plays in the background")
        XCTAssertNotNil(state["active"] as? [String: Any])
        app.activate()
        tap("player-toggle")
        wait("paused") { self.app.buttons["player-toggle"].label == "Play" }
        tap("close-player")
        sleep(1)
        picture("05-home")
    }

    func test3Library() {
        launch()
        logIn()
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 20))
        app.tabBars.buttons["Library"].tap()
        XCTAssertTrue(app.staticTexts["Morning Coffee"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Robin's Finds"].waitForExistence(timeout: 10))
        sleep(1)
        picture("06-library")
        app.staticTexts["Morning Coffee"].tap()
        tap("download")
        wait("downloaded", timeout: 40) { self.app.buttons["download"].label == "Downloaded" }
        sleep(2)
        tap("play-all")
        sleep(2)
        picture("07-playlist")
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["Albums"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Slow Neon"].waitForExistence(timeout: 10))
        sleep(1)
        picture("08-albums")
        app.staticTexts["Slow Neon"].firstMatch.tap()
        sleep(2)
        picture("09-album")
    }

    func test4Search() {
        launch()
        logIn()
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 20))
        app.tabBars.buttons["Search"].tap()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("ember\n")
        tap("import-Salt", timeout: 15)
        sleep(1)
        picture("10-search")
        tap("imports")
        XCTAssertTrue(app.navigationBars["Imports"].waitForExistence(timeout: 10))
        sleep(3)
        picture("11-imports")
    }

    func test5SettingsInGermanAndLight() {
        XCUIDevice.shared.appearance = .light
        launch(["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"])
        logIn()
        tap("settings", timeout: 20)
        XCTAssertTrue(app.navigationBars["Einstellungen"].waitForExistence(timeout: 10))
        sleep(1)
        picture("12-settings-de")
        app.navigationBars.buttons.firstMatch.tap()
        sleep(1)
        picture("13-home-de")
        // The login survives a restart.
        app.terminate()
        launch(reset: false, ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"])
        XCTAssertTrue(app.navigationBars["Start"].waitForExistence(timeout: 15))
        tap("settings")
        app.swipeUp()
        tap("logout")
        app.buttons["Abmelden"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["server"].firstMatch.waitForExistence(timeout: 10))
    }

    private func launch(_ arguments: [String]) { launch(reset: true, arguments) }
}
