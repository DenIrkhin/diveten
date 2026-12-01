import UIKit
import XCTest

/// The fixture data the UI tests use. The app runs with `-ui-testing` and reads the repo's
/// `api/v1/fixtures/` (a Simulator app can read the Mac's disk), so no test needs the network.
enum UITestData {
    static let fixtures = URL(filePath: #filePath)
        .deletingLastPathComponent()  // DiveTenUITests
        .deletingLastPathComponent()  // ios
        .deletingLastPathComponent()  // repo root
        .appending(path: "api/v1/fixtures")
        .path(percentEncoded: false)
    /// The calendar's today in every run: `calendar.json` then has an upcoming dated meet, an
    /// undated meet and a past meet.
    static let today = "2026-11-15"
    /// Alice, Hugo, and the merged id that `athletes-latest.json`'s `merged` maps to Alice.
    static let alice = "00000000-0000-4000-8000-000000000001"
    static let hugo = "00000000-0000-4000-8000-000000000002"
    static let mergedAlice = "00000000-0000-4000-8000-000000000009"
    static let tabs = ["tab.meets", "tab.calendar", "tab.athletes", "tab.clubs", "tab.settings"]
}

extension XCTestCase {
    /// Starts the app on fixture data in `language`. `-AppleLanguages` comes first, so that its
    /// value directly follows it; the app's "System" language is then `language`.
    @MainActor
    func launch(
        _ arguments: [String] = [], language: String = "fr", follows: [String] = [],
        fixtures: String = UITestData.fixtures
    ) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(\(language))", "-ui-testing"] + arguments
        app.launchEnvironment["DIVETEN_FIXTURES"] = fixtures
        app.launchEnvironment["DIVETEN_TODAY"] = UITestData.today
        if !follows.isEmpty {
            app.launchEnvironment["DIVETEN_FOLLOWS"] = follows.joined(separator: ",")
        }
        app.launch()
        return app
    }

    /// The sign-in start button's accessibility value: the app's Debug-only proof summary.
    @MainActor
    func signInProof(_ app: XCUIApplication) -> String {
        app.buttons["signin.start"].value as? String ?? ""
    }

    /// Asserts an English sign-in launch: the literal `-AppleLanguages (en)` arguments and, as the app
    /// reports them, no starting token, the same language and no request yet. Logs and returns the proof.
    @MainActor
    func assertEnglishSignInLaunch(_ app: XCUIApplication, _ start: XCUIElement) -> String {
        XCTAssertEqual(Array(app.launchArguments.prefix(2)), ["-AppleLanguages", "(en)"])
        let expected = [
            "initial_token=none", "current_token=none", "apple_languages=(en)",
            "exchange_requests=0", "authenticated_requests=0", "api_requests=0",
        ]
        let launched = eventually { expected.allSatisfy { signInProof(app).contains($0) } }
        let proof = signInProof(app)
        XCTAssertTrue(launched, proof)
        logCheck("A1", "\(isPhone ? "diveten-iPhone" : "diveten-iPad") launch_args=-AppleLanguages (en) \(proof)")
        return proof
    }

    /// Starts the app signed out in `language` and opens the sample data, as
    /// `testSampleDataWithoutSignIn` does, then waits for the meets list.
    @MainActor
    func launchSample(language: String = "fr") -> XCUIApplication {
        let app = launch(["-ui-testing-signed-out"], language: language)
        let sample = app.buttons["signin.sample"]
        XCTAssertTrue(sample.waitForExistence(timeout: 10), "signin.sample")
        sample.tap()
        XCTAssertTrue(
            row(app, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10), "sample meets")
        return app
    }

    /// The navigation bar's back button.
    @MainActor
    func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    /// From the meets list, opens a meet and one of its events.
    @MainActor
    func openEvent(_ app: XCUIApplication, meet: String, event: String) {
        let meetRow = row(app, "meets.row", meet)
        XCTAssertTrue(meetRow.waitForExistence(timeout: 10), meet)
        meetRow.tap()
        let eventRow = row(app, "meet.event", event)
        XCTAssertTrue(eventRow.waitForExistence(timeout: 10), event)
        eventRow.tap()
        XCTAssertTrue(element(app, "event.list").waitForExistence(timeout: 10), "event.list")
    }

    @MainActor
    var isPhone: Bool {
        UIDevice.current.userInterfaceIdiom == .phone
    }

    /// Checks `condition` every quarter second until it holds or `timeout` runs out.
    @MainActor
    func eventually(timeout: TimeInterval = 10, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return condition()
    }

    /// The button of the tab with this identifier.
    /// - iPhone: iOS 26 and later leave the bottom tab bar's buttons without their accessibility
    ///   identifiers, so this is the button at the tab's position in the tab bar.
    ///   `testTabsOpenTheirLists` checks the five labels in order.
    /// - iPad: the strip at the top keeps the identifiers but shows only the tabs that fit, with
    ///   "Page précédente" and "Page suivante" buttons for the others, so this pages back, then
    ///   forward, until the tab shows.
    @MainActor
    func tab(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        if isPhone {
            return app.tabBars.buttons.element(boundBy: UITestData.tabs.firstIndex(of: id) ?? 0)
        }
        let button = app.buttons[id].firstMatch
        if button.waitForExistence(timeout: 5) { return button }
        let pagers = [
            NSPredicate(format: "label BEGINSWITH[c] 'Page préc' OR label BEGINSWITH[c] 'Previous'"),
            NSPredicate(format: "label BEGINSWITH[c] 'Page suiv' OR label BEGINSWITH[c] 'Next'"),
        ]
        for pager in pagers {
            for _ in 0..<5 where !button.exists {
                let page = app.buttons.matching(pager).firstMatch
                guard page.exists else { break }
                page.tap()
                _ = button.waitForExistence(timeout: 1)
            }
        }
        return button
    }

    /// Taps a tab, after paging to it when the iPad strip hides it.
    @MainActor
    func openTab(_ app: XCUIApplication, _ id: String) {
        let button = tab(app, id)
        XCTAssertTrue(button.waitForExistence(timeout: 10), id)
        button.tap()
    }

    /// The first element with this accessibility identifier.
    @MainActor
    func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// The first element with this accessibility identifier whose label contains `text`.
    @MainActor
    func row(_ app: XCUIApplication, _ id: String, _ text: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", id, text))
            .firstMatch
    }

    /// A text whose label is `text`, ignoring case: a list's section header may show in capitals.
    @MainActor
    func text(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", text)).firstMatch
    }

    /// Saves a screenshot in the result bundle as `<iphone|ipad>-<language>-<name>`: of the app, or with
    /// `screen` of the whole screen, which also shows Safari's login sheet.
    @MainActor
    func shot(_ app: XCUIApplication, _ language: String, _ name: String, screen: Bool = false) {
        let attachment = XCTAttachment(screenshot: screen ? XCUIScreen.main.screenshot() : app.screenshot())
        attachment.name = "\(isPhone ? "iphone" : "ipad")-\(language)-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Records a value a test observed, for the merge gate's evidence: a "CHECK <item> <text>" line in
    /// the xcodebuild log and an activity of the same name in the result bundle.
    @MainActor
    func logCheck(_ item: String, _ text: String) {
        let line = "CHECK \(item) \(text)"
        print(line)
        XCTContext.runActivity(named: line) { _ in }
    }
}
