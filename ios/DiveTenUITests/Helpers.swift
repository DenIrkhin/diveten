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
    /// The tabs in the tab bar's order: the four list tabs, then Rechercher.
    static let tabs = ["tab.meets", "tab.calendar", "tab.athletes", "tab.clubs", "tab.search"]
    /// Each tab's names, French then English: what VoiceOver reads on its tab button or sidebar row.
    static let tabNames: [String: [String]] = [
        "tab.meets": ["Compétitions", "Meets"],
        "tab.calendar": ["Calendrier", "Calendar"],
        "tab.athletes": ["Athlètes", "Athletes"],
        "tab.clubs": ["Clubs"],
        "tab.search": ["Rechercher", "Search"],
    ]
}

/// A tab's element on iPad and how `sidebarTab(_:_:)` found it: `id`, `any-id` or `label`.
struct TabElement {
    let element: XCUIElement
    let via: String
}

extension XCTestCase {
    /// Starts the app on fixture data in `language`. `-AppleLanguages` comes first, so that its
    /// value directly follows it; the app's "System" language is then `language`. `environment` adds
    /// launch environment variables, such as `DIVETEN_REVIEW_DAYS`. On iPad in portrait it then
    /// closes the sidebar iPadOS shows over the list (`closeSidebarOverlay`), unless the launch starts
    /// signed out or in a sign-in flow, or `closesSidebar` is false.
    @MainActor
    func launch(
        _ arguments: [String] = [], language: String = "fr", follows: [String] = [],
        fixtures: String = UITestData.fixtures, environment: [String: String] = [:],
        closesSidebar: Bool = true
    ) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(\(language))", "-ui-testing"] + arguments
        app.launchEnvironment["DIVETEN_FIXTURES"] = fixtures
        app.launchEnvironment["DIVETEN_TODAY"] = UITestData.today
        if !follows.isEmpty {
            app.launchEnvironment["DIVETEN_FOLLOWS"] = follows.joined(separator: ",")
        }
        for (key, value) in environment {
            app.launchEnvironment[key] = value
        }
        app.launch()
        let signIn = arguments.contains {
            $0 == "-ui-testing-signed-out" || $0 == "-ui-testing-token-expired" || $0.hasPrefix("-ui-testing-signin")
        }
        if closesSidebar && !signIn { closeSidebarOverlay(app, wait: 10) }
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
    /// `testSampleDataWithoutSignIn` does, then waits for the meets list and, on iPad in portrait,
    /// closes the sidebar over it.
    @MainActor
    func launchSample(language: String = "fr") -> XCUIApplication {
        let app = launch(["-ui-testing-signed-out"], language: language)
        let sample = app.buttons["signin.sample"]
        XCTAssertTrue(sample.waitForExistence(timeout: 10), "signin.sample")
        sample.tap()
        XCTAssertTrue(
            row(app, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10), "sample meets")
        closeSidebarOverlay(app, wait: 5)
        return app
    }

    /// The navigation bar's back button. On iPad the sidebar may bring a bar of its own, so there it
    /// is the system's `BackButton`, else the leftmost hittable bar button that is not the sidebar's
    /// show/hide button.
    @MainActor
    func back(_ app: XCUIApplication) {
        guard !isPhone else {
            app.navigationBars.buttons.element(boundBy: 0).tap()
            return
        }
        let system = app.navigationBars.buttons["BackButton"].firstMatch
        if system.exists && system.isHittable {
            system.tap()
            return
        }
        let button = app.navigationBars.buttons.allElementsBoundByIndex
            .filter { candidate in
                let label = candidate.label.lowercased()
                return candidate.isHittable && !label.contains("sidebar") && !label.contains("barre latérale")
            }
            .min { $0.frame.minX < $1.frame.minX }
        XCTAssertNotNil(button, "a back button")
        button?.tap()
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

    /// The iPad element of the tab with this identifier, without waiting: the first hittable button,
    /// then cell, carrying the identifier (`id`); another hittable element carrying it (`any-id`);
    /// else the leftmost hittable cell or button named as the tab in `UITestData.tabNames`
    /// (`label`): the sidebar sits at the leading edge, Rechercher's magnifier at the top right.
    /// Nil while none shows.
    @MainActor
    func sidebarTab(_ app: XCUIApplication, _ id: String) -> TabElement? {
        let (back, next) = (stripPager(app, forward: false), stripPager(app, forward: true))
        let backFrame = back.exists ? back.frame : nil
        let nextFrame = next.exists ? next.frame : nil
        // A tab beyond the folded strip's page still exists and says it is hittable, under or past a
        // page arrow, and a tap there does nothing (seen at AX5).
        func shows(_ element: XCUIElement) -> Bool {
            guard element.exists, element.isHittable else { return false }
            let frame = element.frame
            func sameLine(_ arrow: CGRect) -> Bool { arrow.minY < frame.maxY && frame.minY < arrow.maxY }
            if let backFrame, sameLine(backFrame), frame.minX < backFrame.maxX { return false }
            if let nextFrame, sameLine(nextFrame), frame.maxX > nextFrame.minX { return false }
            return true
        }
        for query in [app.buttons, app.cells] {
            let element = query.matching(identifier: id).firstMatch
            if shows(element) { return TabElement(element: element, via: "id") }
        }
        let any = app.descendants(matching: .any).matching(identifier: id).firstMatch
        if shows(any) { return TabElement(element: any, via: "any-id") }
        let named = NSPredicate(format: "label IN %@", UITestData.tabNames[id] ?? [])
        let candidates = (app.cells.matching(named).allElementsBoundByIndex
            + app.buttons.matching(named).allElementsBoundByIndex).filter(shows)
        guard let leftmost = candidates.min(by: { $0.frame.minX < $1.frame.minX }) else { return nil }
        return TabElement(element: leftmost, via: "label")
    }

    /// The folded tab strip's "Page précédente" or "Page suivante" arrow, there only when some tabs
    /// do not fit.
    @MainActor
    func stripPager(_ app: XCUIApplication, forward: Bool) -> XCUIElement {
        app.buttons.matching(
            forward
                ? NSPredicate(format: "label BEGINSWITH[c] 'Page suiv' OR label ==[c] 'Next Page'")
                : NSPredicate(format: "label BEGINSWITH[c] 'Page préc' OR label ==[c] 'Previous Page'")
        ).firstMatch
    }

    /// The button of the tab with this identifier.
    /// - iPhone: iOS 26 and later leave the bottom tab bar's buttons without their accessibility
    ///   identifiers, so this is the button at the tab's position in the tab bar: the four tabs, then
    ///   Rechercher's magnifier. `testTabsOpenTheirLists` checks the labels in order.
    /// - iPad: the sidebar's row (`sidebarTab(_:_:)`). With the sidebar folded into the strip at the
    ///   top, the strip keeps the identifiers but shows only the tabs that fit, with "Page
    ///   précédente" and "Page suivante" buttons for the others, so this pages back, then forward,
    ///   until the tab shows.
    @MainActor
    func tab(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        if isPhone {
            return app.tabBars.buttons.element(boundBy: UITestData.tabs.firstIndex(of: id) ?? 0)
        }
        var found: TabElement?
        _ = eventually(timeout: 5) {
            found = sidebarTab(app, id)
            return found != nil
        }
        if let found { return found.element }
        for forward in [false, true] {
            for _ in 0..<5 {
                let page = stripPager(app, forward: forward)
                guard page.exists, page.isHittable else { break }
                page.tap()
                _ = eventually(timeout: 1) {
                    found = sidebarTab(app, id)
                    return found != nil
                }
                if let found { return found.element }
            }
        }
        return app.buttons[id].firstMatch
    }

    /// Taps a tab: on iPad the sidebar's row, or the strip's button after paging to it.
    @MainActor
    func openTab(_ app: XCUIApplication, _ id: String) {
        let button = tab(app, id)
        XCTAssertTrue(button.waitForExistence(timeout: 10), id)
        button.tap()
    }

    /// Rechercher's button: on iPhone the round magnifier at the right end of the tab bar, found by its
    /// label ("Rechercher", or "Search" in English); on iPad the sidebar's Rechercher (`tab(_:_:)`).
    @MainActor
    func searchButton(_ app: XCUIApplication, label: String = "Rechercher") -> XCUIElement {
        guard isPhone else { return tab(app, "tab.search") }
        return app.tabBars.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    /// Rechercher's magnifier at the top right of its iPad page, which has no identifier. The
    /// sidebar's Rechercher row can carry the same label, so this is the rightmost hittable match,
    /// waited for in the window's right half.
    @MainActor
    func cornerMagnifier(_ app: XCUIApplication, label: String = "Rechercher") -> XCUIElement {
        let matches = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier == ''", label))
        let middle = app.windows.firstMatch.frame.midX
        var corner: XCUIElement?
        _ = eventually {
            corner = matches.allElementsBoundByIndex.filter { $0.isHittable }
                .max { $0.frame.minX < $1.frame.minX }
            return (corner?.frame.minX ?? 0) > middle
        }
        return corner ?? matches.firstMatch
    }

    /// Types `text` and the return key into Rechercher's field, after clearing it. The first time it
    /// opens Rechercher: on iPhone one tap shows the field at the bottom with the keyboard; on iPad the
    /// magnifier at the top right of the page opens the field. SwiftUI's search field has no
    /// identifier; it is the app's only one.
    @MainActor
    func searchFor(_ app: XCUIApplication, _ text: String, label: String = "Rechercher") {
        let field = app.searchFields.firstMatch
        if !field.exists {
            let button = searchButton(app, label: label)
            XCTAssertTrue(button.waitForExistence(timeout: 10), "search button \(label)")
            button.tap()
            if !isPhone && !field.waitForExistence(timeout: 3) {
                let corner = cornerMagnifier(app, label: label)
                XCTAssertTrue(corner.waitForExistence(timeout: 10), "iPad magnifier \(label)")
                corner.tap()
            }
        }
        XCTAssertTrue(field.waitForExistence(timeout: 10), "search field")
        if (field.value(forKey: "hasKeyboardFocus") as? Bool) != true { field.tap() }
        // The keyboard's one-time "slide to type" card covers the keys on a fresh simulator.
        let onboarding = app.buttons.matching(NSPredicate(format: "label IN %@", ["Continue", "Continuer"]))
            .firstMatch
        if onboarding.exists { onboarding.tap() }
        let current = field.value as? String ?? ""
        if !current.isEmpty && current != field.placeholderValue {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        }
        field.typeText(text + "\n")
    }

    /// Hides the keyboard by dragging Rechercher's list, which closes it as it scrolls.
    @MainActor
    func hideKeyboard(_ app: XCUIApplication) {
        guard app.keyboards.count > 0 else { return }
        element(app, "search.list").swipeDown()
        XCTAssertTrue(eventually(timeout: 5) { app.keyboards.count == 0 }, "keyboard hidden")
    }

    /// The tab sidebar's rows on screen: hittable cells carrying a `tab.` identifier, or named as a
    /// tab and in the window's leading half (a list's own cells span the window).
    @MainActor
    func sidebarRows(_ app: XCUIApplication) -> [XCUIElement] {
        let half = app.windows.firstMatch.frame.width / 2
        let names = UITestData.tabNames.values.flatMap { $0 }
        return app.cells.matching(NSPredicate(format: "identifier BEGINSWITH 'tab.' OR label IN %@", names))
            .allElementsBoundByIndex
            .filter { $0.isHittable && ($0.identifier.hasPrefix("tab.") || $0.frame.maxX <= half) }
    }

    /// iPad in portrait: when the tabs first show, iPadOS opens the tab sidebar over the list, and a
    /// tap beside it only closes it. This closes it as a person does, with the sidebar's own hide
    /// button, else a tap on the dimmed list beside it, so the test's next tap reaches the screen;
    /// the tabs then show in the bar at the top. Waits up to `wait` seconds for the sidebar. Does
    /// nothing on iPhone, in landscape (the sidebar stands beside the list) or with no sidebar rows
    /// on screen.
    @MainActor
    func closeSidebarOverlay(_ app: XCUIApplication, wait: TimeInterval = 0) {
        guard !isPhone else { return }
        let window = app.windows.firstMatch.frame
        guard window.height > window.width else { return }
        var rows: [XCUIElement] = []
        _ = eventually(timeout: wait) {
            rows = sidebarRows(app)
            return !rows.isEmpty
        }
        guard !rows.isEmpty else { return }
        let edge = rows.map { $0.frame.maxX }.max() ?? 0
        let toggle = app.buttons.matching(NSPredicate(format: "identifier ==[c] 'ToggleSidebar'"))
            .allElementsBoundByIndex.first { $0.isHittable && $0.frame.minX < edge }
        if let toggle {
            toggle.tap()
        } else {
            app.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: (edge + window.maxX) / 2, dy: window.height * 0.6))
                .tap()
        }
        let closed = eventually(timeout: 5) { sidebarRows(app).isEmpty }
        logCheck(
            "SIDEBAR",
            "ipad portrait sidebar over the list rows=\(rows.count) edge=\(Int(edge)) "
                + "via=\(toggle == nil ? "dim" : "toggle") closed=\(closed)")
    }

    /// Opens Réglages with the gear at the top right of the tab's first screen, after closing the
    /// sidebar iPadOS may show over the list in portrait.
    @MainActor
    func openSettings(_ app: XCUIApplication) {
        closeSidebarOverlay(app, wait: 2)
        let gear = app.buttons["settings.open"].firstMatch
        XCTAssertTrue(gear.waitForExistence(timeout: 10), "settings.open")
        gear.tap()
    }

    /// Closes Réglages' sheet when it shows.
    @MainActor
    func closeSettings(_ app: XCUIApplication) {
        let close = app.buttons["settings.close"].firstMatch
        guard close.waitForExistence(timeout: 5) else { return }
        close.tap()
        XCTAssertTrue(eventually { !close.exists }, "Réglages closed")
    }

    /// The star of a diver's page, a switch to VoiceOver.
    @MainActor
    func followStar(_ app: XCUIApplication) -> XCUIElement {
        app.switches["athlete.follow"]
    }

    /// Whether VoiceOver reads the star as on: this device follows the diver.
    @MainActor
    func isOn(_ star: XCUIElement) -> Bool {
        star.value as? String == "1"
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

    /// Saves screenshots side by side at half size, each under its caption, as one image named
    /// `<iphone|ipad>-<language>-<name>`: one evidence image for several screens.
    @MainActor
    func composite(_ parts: [(caption: String, screenshot: XCUIScreenshot)], _ language: String, _ name: String) {
        let images = parts.map { $0.screenshot.image }
        guard let first = images.first else { return }
        let cell = CGSize(width: first.size.width / 2, height: first.size.height / 2)
        let captionHeight: CGFloat = 24
        let canvas = CGSize(width: cell.width * CGFloat(images.count), height: cell.height + captionHeight)
        let format = UIGraphicsImageRendererFormat()
        format.scale = first.scale
        let image = UIGraphicsImageRenderer(size: canvas, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: canvas))
            for (index, part) in parts.enumerated() {
                let x = cell.width * CGFloat(index)
                (part.caption as NSString).draw(
                    at: CGPoint(x: x + 6, y: 4),
                    withAttributes: [.font: UIFont.boldSystemFont(ofSize: 13), .foregroundColor: UIColor.black])
                images[index].draw(in: CGRect(x: x, y: captionHeight, width: cell.width, height: cell.height))
            }
        }
        let attachment = XCTAttachment(
            uniformTypeIdentifier: "public.png", name: "\(isPhone ? "iphone" : "ipad")-\(language)-\(name)",
            payload: image.pngData(), userInfo: nil)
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

    /// A temporary copy of the fixtures for a test that changes a reply; a teardown block removes it
    /// after the test.
    @MainActor
    func fixtureCopy(_ name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: "\(name)-\(UUID().uuidString)")
        addTeardownBlock { _ = try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.copyItem(at: URL(filePath: UITestData.fixtures), to: folder)
        return folder
    }

    /// Scrolls until `target` is on screen: up first, then down, as a long list only builds the rows
    /// near the screen.
    @MainActor
    func reveal(_ app: XCUIApplication, _ target: XCUIElement) {
        func ready() -> Bool { target.exists && target.isHittable }
        _ = target.waitForExistence(timeout: 5)
        if ready() { return }
        for _ in 0..<8 where !ready() { app.swipeDown() }
        for _ in 0..<8 where !ready() { app.swipeUp() }
        XCTAssertTrue(ready(), "\(target) is not on screen")
    }
}
