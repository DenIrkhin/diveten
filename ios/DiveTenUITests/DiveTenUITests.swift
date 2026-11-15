import UIKit
import XCTest

/// The shell on fixture data. The app runs with `-ui-testing` and reads the repo's
/// `api/v1/fixtures/` (a Simulator app can read the Mac's disk), so no test needs the network.
/// Every test starts the app in French.
final class DiveTenUITests: XCTestCase {
    private static let fixtures = URL(filePath: #filePath)
        .deletingLastPathComponent()  // DiveTenUITests
        .deletingLastPathComponent()  // ios
        .deletingLastPathComponent()  // repo root
        .appending(path: "api/v1/fixtures")
        .path(percentEncoded: false)

    private static let tabs = ["tab.meets", "tab.calendar", "tab.athletes", "tab.clubs", "tab.settings"]
    private static let frenchLabels = ["Compétitions", "Calendrier", "Athlètes", "Clubs", "Réglages"]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// `-AppleLanguages (fr)` comes first, so that its value directly follows it; the app's
    /// "System" language is then French.
    @MainActor
    private func launch(_ arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(fr)", "-ui-testing"] + arguments
        app.launchEnvironment["DIVETEN_FIXTURES"] = Self.fixtures
        app.launch()
        return app
    }

    @MainActor
    private var isPhone: Bool {
        UIDevice.current.userInterfaceIdiom == .phone
    }

    /// Checks `condition` every quarter second until it holds or `timeout` runs out.
    @MainActor
    private func eventually(timeout: TimeInterval = 10, _ condition: () -> Bool) -> Bool {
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
    private func tab(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        if isPhone {
            return app.tabBars.buttons.element(boundBy: Self.tabs.firstIndex(of: id) ?? 0)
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
    private func openTab(_ app: XCUIApplication, _ id: String) {
        let button = tab(app, id)
        XCTAssertTrue(button.waitForExistence(timeout: 10), id)
        button.tap()
    }

    /// The labels of the iPhone tab bar's buttons, from the left.
    @MainActor
    private func tabBarLabels(_ app: XCUIApplication) -> [String] {
        app.tabBars.firstMatch.buttons.allElementsBoundByIndex.map { $0.label }
    }

    /// The meets tab's label, or nil while its button is not found.
    @MainActor
    private func meetsLabel(_ app: XCUIApplication) -> String? {
        let button = tab(app, "tab.meets")
        return button.exists ? button.label : nil
    }

    /// The five tabs are in the web app's order, and each one opens its list.
    @MainActor
    func testTabsOpenTheirLists() throws {
        let app = launch()
        if isPhone {
            XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 10))
            XCTAssertTrue(
                eventually { tabBarLabels(app) == Self.frenchLabels },
                "tab labels: \(tabBarLabels(app))")
        } else {
            let anyTab = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'tab.'")).firstMatch
            XCTAssertTrue(anyTab.waitForExistence(timeout: 10))
            let shown = Self.tabs.map { app.buttons[$0].firstMatch }.filter { $0.exists }
            let xs = shown.map { $0.frame.minX }
            XCTAssertEqual(xs, xs.sorted(), "tab order")
        }

        let lists = [
            ("tab.meets", "Rencontre Test 2026"),
            ("tab.calendar", "Invitation Exemple"),
            ("tab.clubs", "Club Exemple"),
        ]
        for (id, text) in lists {
            openTab(app, id)
            XCTAssertTrue(app.staticTexts[text].waitForExistence(timeout: 10), "\(id): \(text)")
        }

        openTab(app, "tab.settings")
        let email = app.staticTexts["settings.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        XCTAssertEqual(email.label, "parent@example.com")

        // Last: the search field keeps the keyboard up, and a tab tap after it can be lost.
        openTab(app, "tab.athletes")
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("le")
        XCTAssertTrue(app.staticTexts["EXEMPLE, Alice"].waitForExistence(timeout: 10))
    }

    /// A 401 on every request shows the sign-in sheet; after Cancel, the list offers Sign in.
    @MainActor
    func testSignInNeededShowsSignInSheet() throws {
        let app = launch(["-ui-testing-signed-out"])
        let cancel = app.buttons["signin.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["signin.sheet"].firstMatch.exists)
        cancel.tap()
        XCTAssertTrue(app.buttons["load.signIn"].waitForExistence(timeout: 10))
    }

    /// Sign out in Réglages shows the sign-in sheet.
    @MainActor
    func testSignOutShowsSignInSheet() throws {
        let app = launch()
        openTab(app, "tab.settings")
        let signOut = app.buttons["settings.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10))
        signOut.tap()
        XCTAssertTrue(app.buttons["signin.cancel"].waitForExistence(timeout: 10))
    }

    /// The language picker in Réglages renames the tabs: French at launch, English, then French.
    @MainActor
    func testLanguageRenamesTabs() throws {
        let app = launch()
        XCTAssertTrue(eventually { meetsLabel(app) == "Compétitions" }, "meets tab at launch")
        openTab(app, "tab.settings")
        let english = app.buttons["English"]
        XCTAssertTrue(english.waitForExistence(timeout: 10))
        english.tap()
        XCTAssertTrue(eventually(timeout: 20) { meetsLabel(app) == "Meets" }, "meets tab after English")
        app.buttons["Français"].tap()
        XCTAssertTrue(
            eventually(timeout: 20) { meetsLabel(app) == "Compétitions" }, "meets tab after Français")
    }
}
