import XCTest

/// What the app asks VoiceOver to say when something changes away from its focus: a failed sign-in,
/// a search's outcome, a load error and a calendar day's meets. VoiceOver itself does not run in the
/// simulator's UI tests, so these read the announcements the app posted (`announcements`,
/// `AppModel.announce`).
final class AnnouncementTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// The announcements posted since launch, oldest first.
    @MainActor
    private func announced(_ app: XCUIApplication) -> [String] {
        let proof = app.staticTexts["announcements"].firstMatch
        XCTAssertTrue(proof.waitForExistence(timeout: 10), "announcements")
        return proof.label.dropFirst("announced: ".count).split(separator: " | ").map(String.init)
    }

    /// Waits until `text` is the last announcement.
    @MainActor
    private func assertAnnounces(_ app: XCUIApplication, _ text: String) {
        let said = eventually { announced(app).last == text }
        logCheck("ANNOUNCED", "\(announced(app))")
        XCTAssertTrue(said, "expected \(text), announced \(announced(app))")
    }

    /// A refused sign-in is said each time; closing the login sheet says nothing.
    @MainActor
    func testFailedSignIn() throws {
        let app = launch(["-ui-testing-signin-rejected"])
        let start = app.buttons["signin.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10), "signin.start")
        XCTAssertEqual(announced(app), [])
        let failed = "La connexion n'a pas abouti. Réessayez."
        start.tap()
        assertAnnounces(app, failed)
        XCTAssertTrue(eventually { start.isEnabled }, "signin.start enabled")
        start.tap()
        XCTAssertTrue(eventually { announced(app) == [failed, failed] }, "\(announced(app))")
        app.terminate()

        let canceled = launch(["-ui-testing-signin-cancel"])
        XCTAssertTrue(start.waitForExistence(timeout: 10), "signin.start")
        start.tap()
        XCTAssertTrue(eventually { start.isEnabled }, "signin.start enabled")
        XCTAssertEqual(announced(canceled), [])
    }

    /// Rechercher says how many rows it found, or that it found none.
    @MainActor
    func testSearchOutcome() throws {
        let app = launchSample()
        searchFor(app, "le")
        assertAnnounces(app, "4 résultats")
        app.terminate()

        // The sample and fixture athlete search answer every name with the same two divers, so "no
        // result" needs an answer with none.
        let fixtures = try fixtureCopy("diveten-a11y-no-diver")
        try Data(#"{"athletes":[],"hasMore":false}"#.utf8).write(to: fixtures.appending(path: "athletes-search.json"))
        let empty = launch(fixtures: fixtures.path(percentEncoded: false))
        searchFor(empty, "zz")
        assertAnnounces(empty, "Aucun résultat")
        searchFor(empty, "omnium")
        assertAnnounces(empty, "1 résultat")
    }

    /// Offline, a meet with no kept copy says its error, and again after Réessayer.
    @MainActor
    func testLoadError() throws {
        let online = launch()
        XCTAssertTrue(element(online, "meets.row").waitForExistence(timeout: 10), "meets.row")
        online.terminate()
        let app = launch(["-ui-testing-offline"])
        let meet = row(app, "meets.row", "Championnat régional d'hiver")
        reveal(app, meet)
        XCTAssertEqual(announced(app), [])
        meet.tap()
        let offline = "Pas de connexion Internet."
        assertAnnounces(app, offline)
        app.buttons["load.retry"].firstMatch.tap()
        XCTAssertTrue(eventually { announced(app) == [offline, offline] }, "\(announced(app))")
    }

    /// A tapped day of the month grid says its date and its meets.
    @MainActor
    func testCalendarDay() throws {
        let app = launch()
        openTab(app, "tab.calendar")
        let month = app.buttons["Mois"]
        XCTAssertTrue(month.waitForExistence(timeout: 10), "Mois")
        month.tap()
        let day = row(app, "calendar.day", "5 décembre 2026")
        XCTAssertTrue(day.waitForExistence(timeout: 10), "5 décembre 2026")
        day.tap()
        assertAnnounces(app, "5 décembre 2026, Invitation de Noël de Sainte-Ondine")
    }
}
