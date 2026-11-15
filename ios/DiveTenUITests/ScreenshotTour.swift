import XCTest

/// Not a check: saves a screenshot of every screen, in French then English, into the result bundle,
/// for the proof and later the App Store listing. It runs only with
/// `TEST_RUNNER_DIVETEN_SCREENSHOTS=1` in the environment of `xcodebuild test` (ios/README.md);
/// otherwise it is skipped.
final class ScreenshotTour: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testEveryScreen() throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["DIVETEN_SCREENSHOTS"] == "1",
            "Set TEST_RUNNER_DIVETEN_SCREENSHOTS=1 to take the screenshots.")
        for language in ["fr", "en"] {
            tour(language)
        }
    }

    /// Every screen once, following Alice, then the offline line and the offline error.
    @MainActor
    private func tour(_ language: String) {
        let app = launch(language: language, follows: [UITestData.alice])
        let meet = row(app, "meets.row", "Rencontre Test 2026")
        XCTAssertTrue(meet.waitForExistence(timeout: 10))
        shot(app, language, "01-meets")
        meet.tap()
        let event = element(app, "meet.event")
        XCTAssertTrue(event.waitForExistence(timeout: 10))
        shot(app, language, "02-meet")
        event.tap()
        let entry = element(app, "event.row")
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        shot(app, language, "03-event")
        entry.tap()
        XCTAssertTrue(element(app, "entry.dive").waitForExistence(timeout: 10))
        shot(app, language, "04-dives")
        openTab(app, "tab.calendar")
        XCTAssertTrue(element(app, "calendar.row").waitForExistence(timeout: 10))
        shot(app, language, "05-calendar")
        openTab(app, "tab.athletes")
        let followed = element(app, "athletes.followed")
        XCTAssertTrue(followed.waitForExistence(timeout: 10))
        shot(app, language, "06-athletes")
        followed.tap()
        XCTAssertTrue(element(app, "athlete.result").waitForExistence(timeout: 10))
        shot(app, language, "07-athlete")
        openTab(app, "tab.clubs")
        let club = element(app, "clubs.row")
        XCTAssertTrue(club.waitForExistence(timeout: 10))
        shot(app, language, "08-clubs")
        club.tap()
        XCTAssertTrue(element(app, "club.athlete").waitForExistence(timeout: 10))
        shot(app, language, "09-club")
        openTab(app, "tab.settings")
        XCTAssertTrue(element(app, "settings.unfollow").waitForExistence(timeout: 10))
        shot(app, language, "10-settings")

        let offline = launch(["-ui-testing-offline"], language: language)
        let savedMeet = row(offline, "meets.row", "Rencontre Test 2026")
        XCTAssertTrue(savedMeet.waitForExistence(timeout: 10))
        XCTAssertTrue(element(offline, "offline.banner").waitForExistence(timeout: 10))
        shot(offline, language, "11-offline")
        // The tour never opens this meet online, so the device has no copy of it: the offline error.
        let unopenedMeet = row(offline, "meets.row", "Championnat Maquette")
        XCTAssertTrue(unopenedMeet.waitForExistence(timeout: 10))
        unopenedMeet.tap()
        XCTAssertTrue(element(offline, "load.error").waitForExistence(timeout: 10))
        shot(offline, language, "12-offline-error")
    }

    @MainActor
    private func shot(_ app: XCUIApplication, _ language: String, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "\(isPhone ? "iphone" : "ipad")-\(language)-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
