import XCTest

/// Apple's rating prompt and Réglages' "Rate DiveTen" (`ReviewPrompt`). The gear's Debug-only value
/// counts the asks and the prompts `RootView` reached; `-ui-testing` runs never show Apple's prompt
/// except with `-ui-testing-review-prompt`.
final class RatingTests: XCTestCase {
    /// A day of use before any real today, so the launch's own day is a second one.
    private static let earlierDay = "2000-01-01"
    private static let reviewPage = "https://apps.apple.com/app/id6835265959?action=write-review"

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private var device: String {
        isPhone ? "iphone" : "ipad"
    }

    /// From Clubs, opens Alice's page and returns her follow button.
    @MainActor
    private func openAlice(_ app: XCUIApplication) -> XCUIElement {
        let club = row(app, "clubs.row", "Club aquatique de Val-des-Hérons")
        XCTAssertTrue(club.waitForExistence(timeout: 10), "clubs.row")
        club.tap()
        let alice = row(app, "club.athlete", "COURVILLE, Alice")
        XCTAssertTrue(alice.waitForExistence(timeout: 10), "club.athlete")
        alice.tap()
        let follow = app.buttons["athlete.follow"]
        XCTAssertTrue(follow.waitForExistence(timeout: 10), "athlete.follow")
        return follow
    }

    /// Taps the follow button and waits until it is selected (following) or not (not following).
    @MainActor
    private func tap(_ follow: XCUIElement, selected: Bool) {
        follow.tap()
        XCTAssertTrue(
            eventually { follow.isSelected == selected },
            "athlete.follow selected=\(follow.isSelected), expected \(selected)")
    }

    /// Waits past the prompt's 2-second delay, then goes back from Alice's page to Clubs.
    @MainActor
    private func waitThenBackToClubs(_ app: XCUIApplication) {
        Thread.sleep(forTimeInterval: 3)
        back(app)
        back(app)
    }

    /// The gear's Debug-only value on a tab's first screen: `review_asks=<n> review_prompts=<n>`.
    /// Every tab has a gear; off-screen tabs give an empty value, so read the hittable one.
    @MainActor
    private func reviewProof(_ app: XCUIApplication) -> String {
        let gears: XCUIElementQuery = app.buttons.matching(identifier: "settings.open")
        XCTAssertTrue(gears.firstMatch.waitForExistence(timeout: 10), "settings.open")
        logCheck("GEAR", "count=\(gears.count)")
        var visible: XCUIElement?
        for index in 0..<gears.count {
            let gear = gears.element(boundBy: index)
            logCheck("GEAR", "idx=\(index) hittable=\(gear.isHittable) label=\(gear.label) value=\(gear.value as? String ?? "<nil>")")
            if visible == nil && gear.isHittable { visible = gear }
        }
        let gear = visible ?? gears.firstMatch
        let value = gear.value as? String ?? ""
        if value.contains("review_asks=") { return value }
        let overlay = app.staticTexts["settings.reviewProof"].firstMatch
        if overlay.waitForExistence(timeout: 3) {
            logCheck("GEAR", "overlay label=\(overlay.label) value=\(overlay.value as? String ?? "<nil>")")
            if overlay.label.contains("review_asks=") { return overlay.label }
            let overlayValue = overlay.value as? String ?? ""
            if overlayValue.contains("review_asks=") { return overlayValue }
        } else {
            logCheck("GEAR", "overlay missing")
        }
        let label = gear.label
        return label.contains("review_asks=") ? label : value
    }

    /// Day 1: a follow never asks. Day 2: the first follow asks once and reaches Apple's prompt once;
    /// unfollowing and following again in the same version asks nothing more.
    @MainActor
    func testFollowAsksFromTheSecondDayOnce() throws {
        var app = launch()
        openTab(app, "tab.clubs")
        tap(openAlice(app), selected: true)
        waitThenBackToClubs(app)
        let firstDay = reviewProof(app)
        XCTAssertEqual(firstDay, "review_asks=0 review_prompts=0")
        logCheck("A2", "\(device) day 1, follow: \(firstDay)")

        app = launch(environment: ["DIVETEN_REVIEW_DAYS": Self.earlierDay])
        openTab(app, "tab.clubs")
        tap(openAlice(app), selected: true)
        waitThenBackToClubs(app)
        XCTAssertTrue(eventually { reviewProof(app) == "review_asks=1 review_prompts=1" }, reviewProof(app))
        logCheck("A2", "\(device) day 2, first follow: \(reviewProof(app))")

        let follow = openAlice(app)
        tap(follow, selected: false)
        tap(follow, selected: true)
        waitThenBackToClubs(app)
        let again = reviewProof(app)
        XCTAssertEqual(again, "review_asks=1 review_prompts=1")
        logCheck("A2", "\(device) day 2, second follow: \(again)")
    }

    /// The first open on the 3rd day of use asks once; a follow after it asks nothing more.
    @MainActor
    func testThirdDayAsksAtOpen() throws {
        let app = launch(environment: ["DIVETEN_REVIEW_DAYS": "2000-01-01,2000-01-02"])
        XCTAssertTrue(row(app, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        XCTAssertTrue(eventually { reviewProof(app) == "review_asks=1 review_prompts=1" }, reviewProof(app))
        logCheck("A2", "\(device) day 3, at open: \(reviewProof(app))")

        openTab(app, "tab.clubs")
        tap(openAlice(app), selected: true)
        waitThenBackToClubs(app)
        let afterFollow = reviewProof(app)
        XCTAssertEqual(afterFollow, "review_asks=1 review_prompts=1")
        logCheck("A2", "\(device) day 3, follow: \(afterFollow)")
    }

    /// Réglages' last row reads "Évaluer DiveTen" in French and "Rate DiveTen" in English. A tap would
    /// open the App Store's review page (a `-ui-testing` run keeps the URL instead) and asks for no
    /// rating.
    @MainActor
    func testRateRowOpensTheReviewPage() throws {
        for (language, label) in [("fr", "Évaluer DiveTen"), ("en", "Rate DiveTen")] {
            let app = launch(language: language)
            openSettings(app)
            let rate = app.buttons["settings.rate"]
            // Réglages' sheet shows only part of the list: swipe until the row is on screen.
            for _ in 0..<6 where !(rate.exists && rate.isHittable) { app.swipeUp() }
            XCTAssertTrue(rate.exists && rate.isHittable, "settings.rate")
            XCTAssertEqual(rate.label, label)
            XCTAssertEqual(rate.value as? String, "opened_url=none")
            shot(app, language, "a3-settings")
            rate.tap()
            let opened = "opened_url=\(Self.reviewPage)"
            XCTAssertTrue(eventually { rate.value as? String == opened }, rate.value as? String ?? "")
            logCheck("A3", "\(device) \(language) label=\"\(rate.label)\" \(rate.value as? String ?? "")")
            closeSettings(app)
            Thread.sleep(forTimeInterval: 3)
            let proof = reviewProof(app)
            XCTAssertEqual(proof, "review_asks=0 review_prompts=0")
            logCheck("A3", "\(device) \(language) after the tap: \(proof)")
        }
    }

    /// Not a check: with `TEST_RUNNER_DIVETEN_REVIEW_PROMPT=1`, a follow on the 2nd day of use shows
    /// Apple's prompt and the whole screen is saved as `<device>-fr-a2-prompt`. Skipped otherwise.
    @MainActor
    func testPromptScreenshot() throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["DIVETEN_REVIEW_PROMPT"] == "1",
            "Set TEST_RUNNER_DIVETEN_REVIEW_PROMPT=1 to show Apple's rating prompt.")
        let app = launch(["-ui-testing-review-prompt"], environment: ["DIVETEN_REVIEW_DAYS": Self.earlierDay])
        openTab(app, "tab.clubs")
        tap(openAlice(app), selected: true)
        Thread.sleep(forTimeInterval: 5)
        shot(app, "fr", "a2-prompt", screen: true)
        logCheck("A2", "\(device) prompt run: whole screen saved as \(device)-fr-a2-prompt")
    }
}
