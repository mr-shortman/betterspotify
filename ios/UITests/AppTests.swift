/// Uses the app like a person, against `ios/ci/demo_server.py` on port 8000, and takes the pictures of `ios/screenshots`.
import XCTest

@MainActor
final class AppTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = true
        app = XCUIApplication()
        try await setTheme("dark")
    }

    private func setTheme(_ theme: String) async throws {
        _ = try await ask("PATCH", "/api/me", body: ["theme": theme])
    }

    private func launch(reset: Bool = true, _ more: [String] = []) {
        app.launchArguments = (reset ? ["-reset"] : []) + more
        app.launch()
    }

    private func connect() {
        type("server", "http://localhost:8000")
        app.buttons["connect"].tap()
    }

    private func logIn(password: String = "demodemo") {
        connect()
        type("username", "demo")
        type("password", password)
        app.buttons["login"].tap()
        if password == "demodemo" { refuseToSavePassword() }
    }

    /// iOS asks a moment after the login and covers the app with it.
    private func refuseToSavePassword() {
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let end = Date().addingTimeInterval(15)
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
        XCTAssertTrue(field.waitForExistence(timeout: 40), "field \(id)")
        focus(field)
        field.typeText(text)
    }

    /// A slow simulator needs a moment, or a second tap, until the keyboard belongs to the field.
    private func focus(_ field: XCUIElement) {
        for _ in 0..<5 {
            field.tap()
            for _ in 0..<15 {
                if field.value(forKey: "hasKeyboardFocus") as? Bool == true { return }
                RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            }
        }
    }

    private func picture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func tap(_ id: String, timeout: TimeInterval = 30, line: UInt = #line) {
        let element = app.descendants(matching: .any)[id].firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: timeout), "\(id) is missing", line: line)
        if element.exists { element.tap() }
    }

    private func wait(_ what: String, timeout: TimeInterval = 30, line: UInt = #line, _ done: () -> Bool) {
        let end = Date().addingTimeInterval(timeout)
        while !done() && Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.2)) }
        XCTAssertTrue(done(), what, line: line)
    }

    private var title: String { app.staticTexts["player-title"].label }

    /// Asks the server what it knows, as another device would.
    private func session() async throws -> [String: Any] { try await ask("GET", "/api/player") }

    private func ask(_ method: String, _ path: String, body: [String: Any]? = nil) async throws -> [String: Any] {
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
        var request = URLRequest(url: URL(string: "http://localhost:8000" + path)!)
        request.httpMethod = method
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return try await json(request)
    }

    func test1Login() {
        launch()
        type("server", "http://localhost:1")
        picture("00-server")
        app.buttons["connect"].tap()
        XCTAssertTrue(app.staticTexts["message"].waitForExistence(timeout: 40), "no server there")
        let address = app.textFields["server"]
        focus(address)
        address.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 30))
        logIn(password: "wrong password")
        XCTAssertTrue(app.staticTexts["message"].waitForExistence(timeout: 40))
        picture("01-login")
        let field = app.secureTextFields["password"]
        focus(field)
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20) + "demodemo")
        app.buttons["login"].tap()
        refuseToSavePassword()
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 40))
    }

    func test2Playing() async throws {
        launch()
        logIn()
        tap("Glass Harbor", timeout: 40)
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
        // A swipe on the cover changes the track in both directions.
        let beforeSwipe = title
        app.descendants(matching: .any)["player-cover"].firstMatch.swipeLeft()
        wait("swiped to the next track") { self.title != beforeSwipe }
        app.descendants(matching: .any)["player-cover"].firstMatch.swipeRight()
        wait("swiped back") { self.title == beforeSwipe }
        // To the end of the track: the next one starts by itself.
        let second = title
        app.descendants(matching: .any)["scrubber"].firstMatch
            .coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.3)).tap()
        wait("goes on by itself", timeout: 40) { self.title != second && !self.title.isEmpty }

        tap("queue")
        sleep(1)
        picture("03-queue")
        let beforeJump = title
        tap("queue-Afterimage")
        app.buttons["Done"].firstMatch.tap()
        wait("jumped") { self.title == "Afterimage" && beforeJump != "Afterimage" }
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

        // Closed by force while it plays: the new start must not wait for the old process, nor play by itself.
        tap("mini-toggle")
        wait("plays") { self.app.buttons["mini-toggle"].label == "Pause" }
        sleep(2)
        app.terminate()
        launch(reset: false)
        wait("paused after the restart", timeout: 40) { self.app.buttons["mini-toggle"].exists }
        sleep(2)
        XCTAssertEqual(app.buttons["mini-toggle"].label, "Play")
        tap("mini-toggle")
        sleep(3)
        state = try await session()
        XCTAssertEqual(state["is_playing"] as? Bool, true, "plays on the new process")
        XCTAssertGreaterThan(state["position_ms"] as? Int ?? 0, 0)
        tap("mini-toggle")
    }

    func test3Library() {
        launch()
        logIn()
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 40))
        app.tabBars.buttons["Library"].tap()
        XCTAssertTrue(app.staticTexts["Morning Coffee"].waitForExistence(timeout: 40))
        XCTAssertTrue(app.staticTexts["Robin's Finds"].waitForExistence(timeout: 40))
        sleep(1)
        picture("06-library")
        app.staticTexts["Morning Coffee"].tap()
        tap("download")
        wait("downloaded", timeout: 40) { self.app.buttons["download"].label == "Downloaded" }
        sleep(2)
        tap("play-all")
        sleep(2)
        picture("07-playlist")
        // A long swipe queues at once, a short one shows the button. The player is paused, so a swipe that also counts as a tap
        // on the song would start it.
        let toggle = app.buttons["mini-toggle"]
        tap("mini-toggle")
        wait("paused") { toggle.label == "Play" }
        let added = app.staticTexts["Added to the queue"]
        let queue = app.buttons["Add to queue"].firstMatch
        for (from, near, far) in [(0.8, 0.5, 0.02), (0.15, 0.4, 0.95)] {
            swipeRow("track-Glass Harbor", from: from, to: far)
            XCTAssertTrue(added.waitForExistence(timeout: 10), "queued by a long swipe from \(from)")
            wait("message gone") { !added.exists }
            swipeRow("track-Glass Harbor", from: from, to: near)
            XCTAssertTrue(queue.waitForExistence(timeout: 10), "button after a short swipe from \(from)")
            XCTAssertFalse(added.exists, "a short swipe only shows the button")
            XCTAssertEqual(app.buttons["Remove"].firstMatch.exists, from > 0.5, "the other button is only on the left swipe")
            if from > 0.5 { picture("31-queue-swipe") }
            queue.tap()
            XCTAssertTrue(added.waitForExistence(timeout: 10), "queued by the button")
            wait("message gone") { !added.exists }
            XCTAssertEqual(toggle.label, "Play", "a swipe from \(from) is no tap on the song")
        }
        tap("track-Glass Harbor")
        wait("a tap still plays") { toggle.label == "Pause" }
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["Albums"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Slow Neon"].waitForExistence(timeout: 40))
        sleep(1)
        picture("08-albums")
        app.staticTexts["Slow Neon"].firstMatch.tap()
        sleep(2)
        picture("09-album")
    }

    /// Drags a row sideways and lets go without a throw; `from` and `to` are parts of the width of the screen.
    private func swipeRow(_ id: String, from: Double, to: Double, line: UInt = #line) {
        let row = app.buttons[id].firstMatch
        _ = row.waitForExistence(timeout: 20)
        for _ in 0..<5 where !(row.exists && row.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(row.exists, "\(id) is missing", line: line)
        guard row.exists else { return }
        let window = app.windows.firstMatch
        let height = row.frame.midY / window.frame.height
        window.coordinate(withNormalizedOffset: CGVector(dx: from, dy: height)).press(
            forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: to, dy: height)),
            withVelocity: .default, thenHoldForDuration: 0.3)
    }

    /// Opens a menu and taps an entry. A slow simulator may lose a tap while a page still slides in; the log says how
    /// often it took, so that a menu that really does not open is not mistaken for that.
    private func choose(_ title: String, in id: String, line: UInt = #line) {
        let menu = app.descendants(matching: .button)[id].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 40), "\(id) is missing", line: line)
        let entry = app.buttons[title].firstMatch
        for attempt in 1...4 where menu.exists {
            print("MENU \(id) attempt \(attempt) at \(menu.frame) hittable \(menu.isHittable)")
            menu.tap()
            if attempt == 1 { picture("30-menu-\(id)") }
            if entry.waitForExistence(timeout: 10) {
                print("MENU \(id) opened, \(title) at \(entry.frame)")
                entry.tap()
                return
            }
        }
        print("MENU \(id) buttons: \(app.buttons.allElementsBoundByIndex.prefix(30).map { $0.identifier + "|" + $0.label })")
        XCTFail("\(title) is missing in the menu \(id)", line: line)
    }

    func test7PlaylistTools() async throws {
        launch()
        logIn()
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 40))
        app.tabBars.buttons["Library"].tap()
        XCTAssertTrue(app.staticTexts["Morning Coffee"].waitForExistence(timeout: 40))
        app.staticTexts["Morning Coffee"].tap()
        choose("Title", in: "sort-custom")
        func top(_ title: String) -> CGFloat { app.buttons["track-\(title)"].frame.minY }
        wait("sorted by title") { top("First Frost") > 0 && top("First Frost") < top("Glass Harbor") && top("Glass Harbor") < top("Letters Home") }
        sleep(1)
        picture("17-playlist-sorted")
        app.navigationBars.buttons.firstMatch.tap()
        // The same for the list of playlists, which begins with the one that changed last.
        choose("Name", in: "sort-updated")
        wait("playlists by name") {
            self.app.staticTexts["Morning Coffee"].frame.minY < self.app.staticTexts["Night Drive"].frame.minY
        }
        picture("20-library-sorted")
        app.staticTexts["Morning Coffee"].firstMatch.tap()
        wait("remembered") { top("First Frost") > 0 && top("First Frost") < top("Parallel Streets") }

        let paths = try await ask("GET", "/openapi.json")["paths"] as? [String: Any]
        if paths?["/api/playlists/merge"] == nil { return }
        choose("Fork playlist", in: "playlist-menu")
        XCTAssertTrue(app.textFields["fork-name"].waitForExistence(timeout: 20))
        picture("18-fork")
        tap("send")
        XCTAssertTrue(app.staticTexts["Morning Coffee (copy)"].waitForExistence(timeout: 20), "opens the copy")
        choose("Merge playlists", in: "playlist-menu")
        tap("merge-Night Drive")
        picture("19-merge")
        tap("send")
        XCTAssertTrue(app.staticTexts["Morning Coffee (copy) + Night Drive"].waitForExistence(timeout: 20))
    }

    func test4Search() {
        launch()
        logIn()
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 40))
        app.tabBars.buttons["Search"].tap()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 40))
        focus(field)
        field.typeText("ember\n")
        XCTAssertTrue(app.buttons["track-Ember"].waitForExistence(timeout: 40), "found in the library")
        swipeRow("track-Ember", from: 0.75, to: 0.4)
        XCTAssertTrue(app.buttons["Add to queue"].firstMatch.waitForExistence(timeout: 10), "a song of the library is swiped as well")
        app.buttons["Add to queue"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Added to the queue"].waitForExistence(timeout: 10), "queued by the button")
        wait("message gone") { !self.app.staticTexts["Added to the queue"].exists }
        // Swiped far, a song of YouTube Music is imported and queued; swiped a little it can only be imported as well.
        swipeRow("import-Moorings", from: 0.75, to: 0.02)
        XCTAssertTrue(app.staticTexts["Added to the queue"].waitForExistence(timeout: 60), "queued after its import")
        swipeRow("import-Salt", from: 0.75, to: 0.4)
        XCTAssertTrue(app.buttons["Add to queue"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Import"].firstMatch.exists)
        picture("32-search-swipe")
        app.buttons["Import"].firstMatch.tap()
        wait("imported by the button of the swipe") { !self.app.buttons["import-Salt"].exists }
        sleep(1)
        picture("10-search")
        app.buttons["YouTube"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["On YouTube"].waitForExistence(timeout: 20), "searches regular YouTube")
        app.buttons["YouTube Music"].firstMatch.tap()
        app.swipeDown(velocity: .fast)
        app.buttons["By sound"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["On YouTube Music"].waitForNonExistence(timeout: 20), "only the library is searched")
        picture("33-search-sound")
        app.buttons["By name"].firstMatch.tap()
        // A link: the preview stays, and the import starts.
        field.tap()
        field.buttons.firstMatch.tap()
        field.typeText("https://www.youtube.com/watch?v=song0000002\n")
        let button = app.buttons["Import"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 40), "preview of the link")
        sleep(3)
        XCTAssertTrue(button.exists, "the preview stays")
        picture("14-link")
        button.tap()
        sleep(1)
        // While searching the tab bar shows only the last tab.
        app.buttons["Home"].firstMatch.tap()
        tap("imports")
        XCTAssertTrue(app.navigationBars["Imports"].waitForExistence(timeout: 40))
        sleep(3)
        picture("11-imports")
    }

    func test8ArtistOnlyForMe() async throws {
        launch()
        logIn()
        XCTAssertTrue(app.navigationBars["Home"].waitForExistence(timeout: 40))
        app.tabBars.buttons["Search"].tap()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 40))
        focus(field)
        field.typeText("mira\n")
        tap("import-private", timeout: 40)
        wait("private is on") { self.app.buttons["import-private"].firstMatch.isSelected }
        picture("21-search-private")
        tap("music-artist-Mira Falk")
        let button = app.buttons["import-artist"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 40), "page of the artist")
        XCTAssertTrue(app.buttons["import-private"].firstMatch.isSelected, "the switch is the same everywhere")
        XCTAssertTrue(app.buttons["select-Lighthouse"].isSelected, "everything is preselected")
        picture("22-music-artist")
        // A second try after a failure finds it imported already.
        if app.buttons["select-Undertow"].exists {
            tap("select-releases")
            wait("nothing is selected") { !button.isEnabled }
            tap("select-Undertow")
            wait("one release is selected") { button.isEnabled }
            button.tap()
        }
        wait("what is imported cannot be selected") { !self.app.buttons["select-Undertow"].exists }
        picture("24-artist-partly-imported")
        var found: [[String: Any]] = []
        for _ in 0..<60 where found.first?["status"] as? String != "ready" {
            try await Task.sleep(for: .milliseconds(500))
            found = try await ask("GET", "/api/search?q=driftwood")["tracks"] as? [[String: Any]] ?? []
        }
        XCTAssertEqual(found.first?["private"] as? Bool, true)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        field.tap()
        field.buttons.firstMatch.tap()
        field.typeText("driftwood\n")
        let track = app.buttons["track-Driftwood"].firstMatch
        XCTAssertTrue(track.waitForExistence(timeout: 40), "found in the library")
        XCTAssertTrue(track.label.contains("Only you see this"), "has the lock: \(track.label)")
        picture("23-private-track")
    }

    func test6Party() async throws {
        do { _ = try await ask("DELETE", "/api/party") } catch {}
        let known = try await ask("GET", "/api/party")
        try XCTSkipIf(known["epoch"] == nil, "this server knows no parties")
        launch()
        logIn()
        tap("Glass Harbor", timeout: 40)
        tap("mini-player")
        tap("devices")
        tap("start-party")
        app.buttons["Only invited people"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Your party"].waitForExistence(timeout: 20))
        app.switches.matching(identifier: "party-this-device").firstMatch.switches.firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Sound delay of this device"].waitForExistence(timeout: 20), "plays along")
        picture("15-party")
        app.buttons["Done"].firstMatch.tap()
        if app.buttons["player-toggle"].label == "Play" { tap("player-toggle") }
        sleep(5)
        let view = try await ask("GET", "/api/party")
        let party = try XCTUnwrap(view["party"] as? [String: Any])
        XCTAssertEqual(party["is_playing"] as? Bool, true)
        XCTAssertEqual((party["speakers"] as? [Any])?.count, 1)
        picture("16-party-player")
        _ = try await ask("DELETE", "/api/party")
        wait("the own player is back") { self.app.buttons["devices"].label.contains("This device") }
    }

    func test8Radio() async throws {
        launch()
        logIn()
        tap("Glass Harbor", timeout: 40)
        tap("mini-player")
        wait("player") { self.app.staticTexts["player-title"].exists }
        tap("start-radio")
        XCTAssertTrue(app.navigationBars["Radio"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["play-radio"].waitForExistence(timeout: 20))
        let context = try await session()["context"] as? [String: Any]
        XCTAssertEqual(context?["type"] as? String, "radio")
        // The first song was loaded, and it stays when somebody wants that.
        let keep = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'keep-'"))
        XCTAssertTrue(keep.firstMatch.waitForExistence(timeout: 40), "a new song")
        sleep(3)
        picture("21-radio")
        // More songs may arrive meanwhile, so this one is looked for by its name.
        let id = keep.firstMatch.identifier
        app.buttons[id].tap()
        wait("kept") { !self.app.buttons[id].exists }
        tap("mini-player")
        tap("open-radio")
        XCTAssertTrue(app.navigationBars["Radio"].waitForExistence(timeout: 20), "the way from the player")
        // It stands among the playlists until it is hidden.
        app.tabBars.buttons["Library"].firstMatch.tap()
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'listed-radio-'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "among the playlists")
        sleep(1)
        picture("25-radio-library")
        row.tap()
        XCTAssertTrue(app.buttons["play-radio"].waitForExistence(timeout: 20))
        let hide = app.buttons["hide-radio"]
        XCTAssertTrue(hide.waitForExistence(timeout: 20))
        XCTAssertEqual(hide.label, "Hide from playlists", "a symbol that says what it does")
        XCTAssertEqual(hide.frame.midY, app.buttons["radio-playlist"].frame.midY, accuracy: 1, "next to each other")
        tap("hide-radio")
        app.navigationBars.buttons.firstMatch.tap()
        wait("hidden") { !row.exists }
        tap("mini-toggle")
    }

    func test5SettingsInGermanAndLight() async throws {
        try await setTheme("light")
        launch(["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"])
        logIn()
        tap("settings", timeout: 40)
        XCTAssertTrue(app.navigationBars["Einstellungen"].waitForExistence(timeout: 40))
        sleep(1)
        picture("12-settings-de")
        app.navigationBars.buttons.firstMatch.tap()
        sleep(1)
        picture("13-home-de")
        // The login survives a restart.
        app.terminate()
        launch(reset: false, ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"])
        XCTAssertTrue(app.navigationBars["Start"].waitForExistence(timeout: 40))
        tap("settings")
        app.swipeUp()
        tap("logout")
        app.buttons["Abmelden"].firstMatch.tap()
        // The server stays known, and the way back to it is there.
        XCTAssertTrue(app.textFields["username"].waitForExistence(timeout: 40))
        tap("ask-for-server")
        XCTAssertTrue(app.textFields["server"].waitForExistence(timeout: 40))
    }

    private func launch(_ arguments: [String]) { launch(reset: true, arguments) }
}
