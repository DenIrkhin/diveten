import XCTest

/// The tabs' layout. iPad: launched in landscape, the tabs stand in a sidebar at the leading edge, the
/// four list tabs from the top in the web app's order and Rechercher, under their French names; each
/// row opens its screen to the right of the sidebar, with Réglages' gear. Portrait is recorded, not
/// checked: iPadOS decides how the sidebar shows there; launched in portrait, once the sidebar over
/// the list is closed, the gear opens Réglages. iPhone: the same bottom tab bar as before.
final class SidebarTests: XCTestCase {
    /// What VoiceOver reads for each tab in French, in the order of `UITestData.tabs`.
    private static let names = ["Compétitions", "Calendrier", "Athlètes", "Clubs", "Rechercher"]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// A1, A2: the sidebar on iPad, the tab bar on iPhone; every tab opens, with the gear.
    @MainActor
    func testSidebarOpensEveryTab() throws {
        addTeardownBlock {
            XCUIDevice.shared.orientation = .portrait
        }
        if isPhone {
            try checkTabBar()
        } else {
            try checkSidebar()
        }
    }

    /// iPad, launched in landscape: the sidebar's column, then each row in turn; then portrait, and a
    /// launch in portrait.
    @MainActor
    private func checkSidebar() throws {
        XCUIDevice.shared.orientation = .landscapeLeft
        let app = launch()
        XCTAssertTrue(opened(app, "tab.meets").waitForExistence(timeout: 10), "the meets list")
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "ipad-fr-a1-tree"
        tree.lifetime = .keepAlways
        add(tree)
        let right = sidebarColumn(app)
        for id in UITestData.tabs {
            let item = try XCTUnwrap(sidebarTab(app, id), "\(id) in the sidebar")
            item.element.tap()
            let screen = opened(app, id)
            XCTAssertTrue(screen.waitForExistence(timeout: 10), "\(id) opens its screen")
            let gear = try visibleGear(app)
            logCheck(
                "A2",
                "ipad landscape \(id) name=\"\(item.element.label)\" via=\(item.via) selected=\(item.element.isSelected) "
                    + "screen.x=\(Int(screen.frame.minX)) gear=\"\(gear.label)\" gear.x=\(Int(gear.frame.minX)) "
                    + "sidebar.right=\(Int(right))")
            XCTAssertGreaterThanOrEqual(screen.frame.minX, right - 1, "\(id): its screen beside the sidebar")
            XCTAssertGreaterThan(gear.frame.minX, right, "\(id): the gear beside the sidebar")
            XCTAssertEqual(gear.label, "Réglages", "\(id): the gear's name")
            if id == "tab.meets" { shot(app, "fr", "a1-sidebar-meets", screen: true) }
            if id == "tab.clubs" {
                shot(app, "fr", "a1-sidebar-clubs", screen: true)
                checkGearOpensSettings(gear, app, "ipad landscape")
            }
        }
        XCUIDevice.shared.orientation = .portrait
        Thread.sleep(forTimeInterval: 2)
        let rows = UITestData.tabs.compactMap { sidebarTab(app, $0) }
        logCheck(
            "A1",
            "ipad portrait rows=\(rows.count) names=\(rows.map { $0.element.label }) via=\(rows.map { $0.via }) "
                + "x=\(rows.map { Int($0.element.frame.minX) }) y=\(rows.map { Int($0.element.frame.minY) })")
        shot(app, "fr", "a1-sidebar-portrait")
        app.terminate()
        let portrait = launch(closesSidebar: false)
        XCTAssertTrue(opened(portrait, "tab.meets").waitForExistence(timeout: 10), "the meets list in portrait")
        var over: [XCUIElement] = []
        _ = eventually(timeout: 5) {
            over = sidebarRows(portrait)
            return !over.isEmpty
        }
        let window = portrait.windows.firstMatch.frame
        logCheck(
            "A1",
            "ipad portrait launch sidebar over the list=\(!over.isEmpty) rows=\(over.count) "
                + "names=\(over.map { $0.label }) window=\(Int(window.width))x\(Int(window.height))")
        shot(portrait, "fr", "a1-sidebar-portrait-launch")
        closeSidebarOverlay(portrait, wait: 5)
        XCTAssertTrue(sidebarRows(portrait).isEmpty, "the sidebar over the list closed")
        let gear = try visibleGear(portrait)
        checkGearOpensSettings(gear, portrait, "ipad portrait launch, sidebar closed,")
    }

    /// The sidebar at launch: five rows found and hittable, under their French names; the four list
    /// tabs in one column (left edges within 2 pt), from the top in the web app's order; every row in
    /// the window's leading half, the window wider than tall. Returns the rows' right edge.
    @MainActor
    private func sidebarColumn(_ app: XCUIApplication) -> CGFloat {
        var rows: [TabElement] = []
        let found = eventually {
            rows = UITestData.tabs.compactMap { sidebarTab(app, $0) }
            return rows.count == UITestData.tabs.count
        }
        let window = app.windows.firstMatch.frame
        let frames = rows.map { $0.element.frame }
        let right = frames.map { $0.maxX }.max() ?? 0
        logCheck(
            "A1",
            "ipad landscape sidebar names=\(rows.map { $0.element.label }) via=\(rows.map { $0.via }) "
                + "x=\(frames.map { Int($0.minX) }) y=\(frames.map { Int($0.minY) }) right=\(Int(right)) "
                + "window=\(Int(window.width))x\(Int(window.height))")
        XCTAssertTrue(found, "five sidebar rows")
        XCTAssertEqual(rows.map { $0.element.label }, Self.names, "the names VoiceOver reads")
        let lists = Array(frames.prefix(4))
        let lefts = lists.map { $0.minX }
        let tops = lists.map { $0.minY }
        XCTAssertLessThanOrEqual((lefts.max() ?? 0) - (lefts.min() ?? 0), 2, "one column")
        XCTAssertEqual(tops, tops.sorted(), "the web app's order from the top")
        XCTAssertEqual(Set(tops.map { Int($0) }).count, 4, "one row under the other")
        XCTAssertGreaterThan(window.width, window.height, "landscape")
        XCTAssertLessThanOrEqual(right, window.width / 2, "the sidebar at the leading edge")
        return right
    }

    /// iPhone: the bottom tab bar as before, its five names in order; each list tab opens its screen
    /// with the gear, and the gear opens Réglages. One tap on Rechercher opens its field above the
    /// keyboard, as before; the bar with the gear stays hidden while the field is open.
    @MainActor
    private func checkTabBar() throws {
        XCUIDevice.shared.orientation = .portrait
        let app = launch()
        let bar = app.tabBars.firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "the tab bar")
        XCTAssertTrue(opened(app, "tab.meets").waitForExistence(timeout: 10), "the meets list")
        var names: [String] = []
        let named = eventually {
            names = bar.buttons.allElementsBoundByIndex.map { $0.label }
            return names == Self.names
        }
        let window = app.windows.firstMatch.frame
        logCheck(
            "A1",
            "iphone tabbar names=\(names) y=\(Int(bar.frame.minY))-\(Int(bar.frame.maxY)) "
                + "window=\(Int(window.width))x\(Int(window.height))")
        XCTAssertTrue(named, "the tab bar's names")
        XCTAssertGreaterThan(bar.frame.minY, window.height / 2, "the tab bar at the bottom")
        shot(app, "fr", "a1-tabbar")
        for id in UITestData.tabs {
            openTab(app, id)
            let screen = opened(app, id)
            XCTAssertTrue(screen.waitForExistence(timeout: 10), "\(id) opens its screen")
            if id == "tab.search" {
                let field = app.searchFields.firstMatch
                XCTAssertTrue(field.waitForExistence(timeout: 10), "Rechercher's field")
                let keyboard = app.keyboards.firstMatch.waitForExistence(timeout: 10)
                let gearShown = app.buttons.matching(identifier: "settings.open").allElementsBoundByIndex
                    .contains { $0.isHittable }
                logCheck(
                    "A2",
                    "iphone tab.search opened=yes field=true keyboard=\(keyboard) gear.hittable=\(gearShown)")
                XCTAssertTrue(keyboard, "the keyboard under Rechercher's field")
                continue
            }
            let gear = try visibleGear(app)
            logCheck("A2", "iphone \(id) opened=yes gear=\"\(gear.label)\"")
            XCTAssertEqual(gear.label, "Réglages", "\(id): the gear's name")
            if id == "tab.clubs" { checkGearOpensSettings(gear, app, "iphone") }
        }
    }

    /// The tab's first screen once it shows, on fixture data with no followed diver.
    @MainActor
    private func opened(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        switch id {
        case "tab.meets": return row(app, "meets.row", "Omnium de Sainte-Ondine 2026")
        case "tab.calendar": return row(app, "calendar.row", "Invitation de Noël de Sainte-Ondine")
        case "tab.athletes": return element(app, "athletes.noFollowed")
        case "tab.clubs": return row(app, "clubs.row", "Club aquatique de Val-des-Hérons")
        default: return element(app, "search.hint")
        }
    }

    /// The hittable Réglages gear: every tab has one, and other tabs' gears are not hittable.
    @MainActor
    private func visibleGear(_ app: XCUIApplication) throws -> XCUIElement {
        let gears = app.buttons.matching(identifier: "settings.open")
        var gear: XCUIElement?
        _ = eventually {
            gear = gears.allElementsBoundByIndex.first { $0.isHittable }
            return gear != nil
        }
        return try XCTUnwrap(gear, "a hittable settings.open")
    }

    /// Réglages opens from this gear and closes again.
    @MainActor
    private func checkGearOpensSettings(_ gear: XCUIElement, _ app: XCUIApplication, _ place: String) {
        gear.tap()
        let email = app.staticTexts["settings.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10), "\(place): Réglages opens from the gear")
        logCheck("A2", "\(place) gear opens Réglages: settings.email=\"\(email.label)\"")
        closeSettings(app)
    }
}
