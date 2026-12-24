import XCTest

/// Opens the club page, a club follow, "Ajouter au calendrier", a result's picture, a dive's details
/// and the home-screen widget, and saves one or more screenshots of each.
final class NewScreensTests: XCTestCase {
    private let club = "Club aquatique de Val-des-Hérons"
    private let omnium = "Omnium de Sainte-Ondine 2026"
    private let oneMetre = "Filles 13-14 1\u{00A0}m Finale"

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// The club page: the medals, then Palmarès with its best results in DiveTen, its best
    /// athletes by board, age groups and seasons. Its best result opens the dives.
    @MainActor
    func testClubPage() throws {
        let app = launch()
        openClub(app)
        let medals = element(app, "club.medals")
        XCTAssertTrue(medals.waitForExistence(timeout: 10), "club.medals")
        for medal in ["Or 1", "Argent 1", "Bronze 1"] {
            XCTAssertTrue(medals.label.contains(medal), medals.label)
        }
        shot(app, "fr", "club-page")
        app.buttons["Palmarès"].tap()
        let best = row(app, "club.bestInDiveTen", "COURVILLE, Alice")
        XCTAssertTrue(best.waitForExistence(timeout: 10), "club.bestInDiveTen")
        XCTAssertTrue(best.label.contains("Total "), best.label)
        shot(app, "fr", "club-highlights")
        app.swipeUp()
        XCTAssertTrue(row(app, "club.best", "VERVILLE, Chloé").exists, "club.best")
        shot(app, "fr", "club-highlights-end")
        reveal(app, best)
        best.tap()
        XCTAssertTrue(element(app, "entry.dive").waitForExistence(timeout: 10), "the best result's dives")
    }

    /// The club page's star follows the club, which then shows in Athlètes and opens from there; a
    /// second tap takes it off.
    @MainActor
    func testFollowClub() throws {
        let app = launch()
        openClub(app)
        let star = app.switches["club.follow"]
        XCTAssertTrue(star.waitForExistence(timeout: 10), "club.follow")
        XCTAssertEqual(star.label, "Suivre \(club)")
        XCTAssertFalse(isOn(star), "off before the tap")
        star.tap()
        XCTAssertTrue(eventually { isOn(star) }, "on after the tap")
        shot(app, "fr", "follow-club-star")
        openTab(app, "tab.athletes")
        let followed = row(app, "athletes.followedClub", club)
        XCTAssertTrue(followed.waitForExistence(timeout: 10), "athletes.followedClub")
        shot(app, "fr", "follow-club-athletes")
        followed.tap()
        XCTAssertTrue(star.waitForExistence(timeout: 10), "the club page from Athlètes")
        XCTAssertTrue(eventually { isOn(star) }, "still on")
        star.tap()
        XCTAssertTrue(eventually { !isOn(star) }, "off after the second tap")
        back(app)
        XCTAssertTrue(element(app, "athletes.noFollowed").waitForExistence(timeout: 10), "no club followed")
    }

    /// "Ajouter au calendrier" on the calendar's upcoming meet and on a meet's page: the system's
    /// event editor opens with the meet, and its add button saves and closes it.
    @MainActor
    func testAddMeetToCalendar() throws {
        let app = launch()
        openTab(app, "tab.calendar")
        XCTAssertTrue(element(app, "calendar.row").waitForExistence(timeout: 10), "calendar.row")
        shot(app, "fr", "calendar-add-button")
        addToCalendar(app, "Invitation de Noël de Sainte-Ondine", "calendar-editor")
        openTab(app, "tab.meets")
        let meet = row(app, "meets.row", omnium)
        XCTAssertTrue(meet.waitForExistence(timeout: 10), omnium)
        meet.tap()
        XCTAssertTrue(element(app, "meet.event").waitForExistence(timeout: 10), "meet.event")
        shot(app, "fr", "calendar-meet-page")
        addToCalendar(app, omnium, "calendar-meet-editor")
    }

    /// A ranking row's long press offers "Partager le résultat". The share button of a result opens
    /// the share sheet with its picture, which Save to Files keeps as `DiveTen.png`. The sheet follows
    /// the app's or the device's language.
    @MainActor
    func testShareResult() throws {
        let app = launch()
        openEvent(app, meet: omnium, event: oneMetre)
        let result = row(app, "event.row", "COURVILLE, Alice")
        XCTAssertTrue(result.waitForExistence(timeout: 10), "event.row")
        result.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Partager le résultat"].firstMatch.waitForExistence(timeout: 10), "the row's menu")
        shot(app, "fr", "share-row-menu", screen: true)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        XCTAssertTrue(eventually { result.isHittable }, "the menu closed")
        result.tap()
        let share = app.buttons["result.share"]
        XCTAssertTrue(share.waitForExistence(timeout: 10), "result.share")
        shot(app, "fr", "share-entry")
        share.tap()
        func action(_ names: [String]) -> XCUIElement {
            app.cells.matching(NSPredicate(format: "label IN %@", names)).firstMatch
        }
        XCTAssertTrue(action(["Copier", "Copy"]).waitForExistence(timeout: 20), "the share sheet")
        shot(app, "fr", "share-sheet", screen: true)
        let more = action(["View More", "Afficher plus", "Voir plus"])
        if more.exists { more.tap() }
        let files = action(["Save to Files", "Enregistrer dans Fichiers"])
        let listed = files.waitForExistence(timeout: 5)
        shot(app, "fr", "share-sheet-more", screen: true)
        if !listed { print(app.debugDescription) }
        XCTAssertTrue(listed, "Save to Files")
        files.tap()
        let save = app.navigationBars.buttons
            .matching(NSPredicate(format: "label IN %@", ["Save", "Enregistrer", "Done", "OK"])).firstMatch
        let opened = save.waitForExistence(timeout: 20)
        Thread.sleep(forTimeInterval: 2)
        shot(app, "fr", "share-files", screen: true)
        if !opened { print(app.debugDescription) }
        XCTAssertTrue(opened, "the Files sheet's save button")
        save.tap()
        XCTAssertTrue(eventually(timeout: 20) { share.isHittable }, "the result again")
    }

    /// The share sheet offers "Save Image", which keeps the result's picture in Photos and leaves the
    /// app running. Without `NSPhotoLibraryAddUsageDescription` the action is not offered.
    @MainActor
    func testSaveResultImage() throws {
        let app = launch()
        openEvent(app, meet: omnium, event: oneMetre)
        row(app, "event.row", "COURVILLE, Alice").tap()
        let share = app.buttons["result.share"]
        XCTAssertTrue(share.waitForExistence(timeout: 10), "result.share")
        share.tap()
        func action(_ predicate: NSPredicate) -> XCUIElement { app.cells.matching(predicate).firstMatch }
        XCTAssertTrue(
            action(NSPredicate(format: "label IN %@", ["Copier", "Copy"])).waitForExistence(timeout: 20),
            "the share sheet")
        let save = action(NSPredicate(format: "label == 'Save Image' OR label BEGINSWITH 'Enregistrer l'"))
        let more = action(NSPredicate(format: "label IN %@", ["View More", "Afficher plus", "Voir plus"]))
        if !save.exists && more.exists { more.tap() }
        XCTAssertTrue(save.waitForExistence(timeout: 10), "Save Image")
        save.tap()
        // The first time, iOS asks to add to Photos.
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons
            .matching(NSPredicate(format: "label IN %@", ["Allow", "Autoriser", "OK"])).firstMatch
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        XCTAssertTrue(eventually(timeout: 20) { share.isHittable }, "the result again")
        XCTAssertEqual(app.state, .runningForeground)
    }

    /// A tap on a 401C dive opens what the code means, the diver's record on it and its DDs.
    @MainActor
    func testDiveDetails() throws {
        let folder = try fixtureCopy("dive-401C")
        let entry = folder.appending(path: "entry.json")
        let dives = try String(contentsOf: entry, encoding: .utf8).replacingOccurrences(of: "103B", with: "401C")
        try dives.write(to: entry, atomically: true, encoding: .utf8)
        try dive401C.write(to: folder.appending(path: "dive-401C.json"), atomically: true, encoding: .utf8)
        let app = launch(fixtures: folder.path(percentEncoded: false))
        openEvent(app, meet: omnium, event: oneMetre)
        row(app, "event.row", "COURVILLE, Alice").tap()
        let dive = row(app, "entry.dive", "401C")
        XCTAssertTrue(dive.waitForExistence(timeout: 10), "401C")
        shot(app, "fr", "dive-entry")
        dive.tap()
        XCTAssertTrue(element(app, "dive.list").waitForExistence(timeout: 10), "dive.list")
        XCTAssertTrue(app.navigationBars["401C"].exists, "the page's title")
        shot(app, "fr", "dive-401C")
        app.swipeUp()
        shot(app, "fr", "dive-401C-end")
    }

    /// The club page and a dive's details in English.
    @MainActor
    func testInEnglish() throws {
        let app = launch(language: "en")
        openClub(app)
        app.buttons["Highlights"].tap()
        let best = row(app, "club.bestInDiveTen", "COURVILLE, Alice")
        XCTAssertTrue(best.waitForExistence(timeout: 10), "club.bestInDiveTen")
        shot(app, "en", "club-highlights")
        best.tap()
        let dive = row(app, "entry.dive", "103B")
        XCTAssertTrue(dive.waitForExistence(timeout: 10), "103B")
        dive.tap()
        XCTAssertTrue(element(app, "dive.list").waitForExistence(timeout: 10), "dive.list")
        shot(app, "en", "dive-103B")
    }

    /// The home-screen widget: added from the widget gallery, it shows the followed diver's latest
    /// result, and a tap opens the dives in the app. It changes the simulator's home screen and the
    /// app's Keychain token, so it runs only with `TEST_RUNNER_DIVETEN_WIDGET=1`.
    @MainActor
    func testWidget() throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["DIVETEN_WIDGET"] == "1",
            "Set TEST_RUNNER_DIVETEN_WIDGET=1 to add the widget to the home screen.")
        let app = launch(["-ui-testing-widget"], follows: [UITestData.alice])
        XCTAssertTrue(row(app, "meets.row", omnium).waitForExistence(timeout: 10), omnium)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        func button(_ names: [String]) -> XCUIElement {
            springboard.buttons.matching(NSPredicate(format: "label IN %@", names)).firstMatch
        }
        func tap(_ element: XCUIElement, _ step: String) {
            let found = element.waitForExistence(timeout: 15)
            if !found {
                shot(springboard, "fr", "widget-missing-\(step)", screen: true)
                print(springboard.debugDescription)
            }
            XCTAssertTrue(found, step)
            element.tap()
        }
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)).press(forDuration: 2)
        tap(button(["Edit", "Modifier"]), "edit")
        tap(button(["Add Widget", "Ajouter un widget"]), "add-widget")
        let search = springboard.searchFields.firstMatch
        tap(search, "search")
        search.typeText("DiveTen")
        let found = springboard.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'DiveTen' AND elementType != %d", XCUIElement.ElementType.icon.rawValue))
        tap(found.firstMatch, "gallery-row")
        let add = springboard.buttons
            .matching(NSPredicate(format: "label CONTAINS 'Add Widget' OR label CONTAINS 'Ajouter le widget'")).firstMatch
        _ = add.waitForExistence(timeout: 15)
        Thread.sleep(forTimeInterval: 3)
        shot(springboard, "fr", "widget-gallery", screen: true)
        springboard.swipeLeft()
        Thread.sleep(forTimeInterval: 2)
        shot(springboard, "fr", "widget-gallery-medium", screen: true)
        springboard.swipeRight()
        tap(add, "gallery-add")
        XCUIDevice.shared.press(.home)
        let widget = springboard.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS 'COURVILLE, Alice'")).firstMatch
        let shown = widget.waitForExistence(timeout: 20)
        shot(springboard, "fr", "widget-home", screen: true)
        if !shown { print(springboard.debugDescription) }
        XCTAssertTrue(shown, "the widget shows Alice's result")
        widget.tap()
        XCTAssertTrue(app.buttons["result.close"].waitForExistence(timeout: 20), "the result's sheet")
        XCTAssertTrue(element(app, "entry.dive").waitForExistence(timeout: 10), "the result's dives")
        shot(app, "fr", "widget-tap", screen: true)
    }

    // MARK: - Steps

    @MainActor
    private func openClub(_ app: XCUIApplication) {
        openTab(app, "tab.clubs")
        let clubRow = row(app, "clubs.row", club)
        XCTAssertTrue(clubRow.waitForExistence(timeout: 10), "clubs.row")
        clubRow.tap()
        XCTAssertTrue(element(app, "club.athlete").waitForExistence(timeout: 10), "club.athlete")
    }

    /// Taps the add button of the meet named `title`, then saves the system's editor, which follows
    /// the device's language.
    @MainActor
    private func addToCalendar(_ app: XCUIApplication, _ title: String, _ name: String) {
        let button = row(app, "calendar.add", title)
        reveal(app, button)
        XCTAssertEqual(button.label, "Ajouter au calendrier, \(title)")
        button.tap()
        let save = app.navigationBars.buttons
            .matching(NSPredicate(format: "label IN %@", ["Done", "Add", "Terminé", "OK", "Ajouter"])).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 20), "the event editor's save button")
        shot(app, "fr", name, screen: true)
        save.tap()
        XCTAssertTrue(eventually { !save.exists && button.isHittable }, "the event editor closed")
    }

    /// What the website answers for `GET /api/v1/dives/401C` with one such dive by Alice.
    private let dive401C = """
        {
          "code": "401C",
          "parts": [
            {
              "code": "401C",
              "decoded": {
                "group": "inward", "direction": "inward", "flying": false, "somersaults": 0.5, "twists": 0,
                "position": "tuck"
              }
            }
          ],
          "dd": [{ "height": "1M", "values": [{ "dd": 1.6, "count": 1 }] }],
          "athletes": [
            {
              "id": "00000000-0000-4000-8000-000000000001", "name": "COURVILLE, Alice", "count": 1, "best": 32,
              "average": 32, "heights": [{ "height": "1M", "count": 1, "best": 32, "average": 32 }]
            }
          ]
        }
        """
}
