import UIKit
import XCTest

/// The app on fixture data (Helpers.swift). Every test starts the app in French unless it says
/// otherwise.
final class DiveTenUITests: XCTestCase {
    private static let frenchLabels = ["Compétitions", "Calendrier", "Athlètes", "Clubs", "Réglages"]

    /// The temporary fixture folder of `testEntryStandingsOnlyNote`, removed after the test.
    private var standingsFolder: URL?

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        if let standingsFolder { try? FileManager.default.removeItem(at: standingsFolder) }
        standingsFolder = nil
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

    /// Clears Athlètes' search field with its clear button (labelled `clear`) when it has text, then
    /// types `text` and the return key.
    @MainActor
    private func searchFor(_ app: XCUIApplication, _ text: String, clear: String) {
        let clearButton = app.buttons.matching(NSPredicate(format: "label == %@", clear)).firstMatch
        if clearButton.exists { clearButton.tap() }
        let search = app.textFields["athletes.search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10), "athletes.search")
        search.tap()
        search.typeText(text + "\n")
    }

    /// The result rows of Athlètes from one snapshot of the app, top to bottom. A snapshot keeps its
    /// frames and labels when a search changes the row count, which a live indexed element does not.
    @MainActor
    private func resultRows(_ app: XCUIApplication) throws -> [any XCUIElementSnapshot] {
        func collect(_ node: any XCUIElementSnapshot) -> [any XCUIElementSnapshot] {
            let own = node.elementType == .button && node.identifier == "athletes.result" ? [node] : []
            return own + node.children.flatMap(collect)
        }
        return collect(try app.snapshot()).sorted { $0.frame.minY < $1.frame.minY }
    }

    /// Waits until one snapshot's result rows carry exactly `labels`, and returns that snapshot's
    /// rows. A snapshot that fails is `nil`, never an empty list.
    @MainActor
    private func waitForResultRows(_ app: XCUIApplication, labels: [String]) throws -> [any XCUIElementSnapshot] {
        var observed: [any XCUIElementSnapshot]?
        let matched = eventually {
            observed = try? resultRows(app)
            return observed?.map(\.label) == labels
        }
        XCTAssertTrue(
            matched, "result rows: expected \(labels), last observed \(String(describing: observed?.map(\.label)))")
        return try XCTUnwrap(observed)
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
            let shown = UITestData.tabs.map { app.buttons[$0].firstMatch }.filter { $0.exists }
            let xs = shown.map { $0.frame.minX }
            XCTAssertEqual(xs, xs.sorted(), "tab order")
        }

        let lists = [
            ("tab.meets", "meets.row", "Omnium de Sainte-Ondine 2026"),
            ("tab.calendar", "calendar.row", "Invitation de Noël de Sainte-Ondine"),
            ("tab.clubs", "clubs.row", "Club aquatique de Val-des-Hérons"),
        ]
        for (tabId, rowId, label) in lists {
            openTab(app, tabId)
            XCTAssertTrue(row(app, rowId, label).waitForExistence(timeout: 10), "\(tabId): \(label)")
        }

        openTab(app, "tab.settings")
        let email = app.staticTexts["settings.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        XCTAssertEqual(email.label, "parent@example.com")

        openTab(app, "tab.athletes")
        let search = app.textFields["athletes.search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("le\n")
        XCTAssertTrue(row(app, "athletes.result", "COURVILLE, Alice").waitForExistence(timeout: 10))
    }

    /// A 401 on every request shows the sign-in sheet with Se connecter; after Cancel, the list
    /// offers Sign in.
    @MainActor
    func testSignInNeededShowsSignInSheet() throws {
        let app = launch(["-ui-testing-signed-out"])
        let cancel = app.buttons["signin.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["signin.sheet"].firstMatch.exists)
        XCTAssertEqual(app.buttons["signin.start"].label, "Se connecter")
        XCTAssertFalse(app.staticTexts["signin.error"].exists)
        cancel.tap()
        XCTAssertTrue(app.buttons["load.signIn"].waitForExistence(timeout: 10))
    }

    /// Se connecter shows iOS's prompt naming the site; Annuler leaves the sign-in sheet with no
    /// error.
    @MainActor
    func testSignInPromptNamesTheSite() throws {
        let app = launch(["-ui-testing-signed-out"])
        let start = app.buttons["signin.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10), "signin.start")
        start.tap()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let host = NSPredicate(
            format: "label CONTAINS[c] 'i-den.click' OR label CONTAINS[c] 'diveten.com'")
        // Touch nothing while polling: XCTest's automatic alert handling would close the prompt.
        var kind = ""
        var prompt: XCUIElement?
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline && prompt == nil {
            let candidates: [(String, XCUIElement)] = [
                ("app-alert", app.alerts.firstMatch),
                ("springboard-alert", springboard.alerts.firstMatch),
                ("springboard-text", springboard.descendants(matching: .any).matching(host).firstMatch),
                ("app-text", app.descendants(matching: .any).matching(host).firstMatch),
            ]
            for (name, element) in candidates where element.exists {
                kind = name
                prompt = element
                break
            }
            if prompt == nil { Thread.sleep(forTimeInterval: 0.5) }
        }
        guard let prompt else {
            logCheck(
                "A4",
                "no-prompt start.enabled=\(start.isEnabled) signin.error=\(app.staticTexts["signin.error"].exists) signin.sheet=\(app.descendants(matching: .any)["signin.sheet"].firstMatch.exists)"
            )
            let missing = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            missing.name = "\(isPhone ? "iphone" : "ipad")-no-prompt"
            missing.lifetime = .keepAlways
            add(missing)
            print(springboard.debugDescription)
            XCTFail("no iOS prompt within 30 s")
            return
        }

        let isAlert = kind.hasSuffix("alert")
        let shown =
            isAlert
            ? ([prompt.label] + prompt.staticTexts.allElementsBoundByIndex.map(\.label))
                .joined(separator: " | ")
            : prompt.label
        logCheck("A4", "prompt (\(kind)) \(shown)")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "\(isPhone ? "iphone" : "ipad")-prompt"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertTrue(shown.contains("diveten.com"), "prompt: \(shown)")

        // Only Annuler or Cancel is tapped; the sheet's own Annuler (signin.cancel) never is.
        let searched: XCUIElement
        let cancelButton: XCUIElement
        switch kind {
        case "app-alert", "springboard-alert":
            searched = prompt
            cancelButton =
                prompt.buttons["Annuler"].exists ? prompt.buttons["Annuler"] : prompt.buttons["Cancel"]
        case "springboard-text":
            searched = springboard
            cancelButton =
                springboard.buttons["Annuler"].exists
                ? springboard.buttons["Annuler"] : springboard.buttons["Cancel"]
        default:
            searched = app
            cancelButton = app.buttons.matching(
                NSPredicate(
                    format:
                        "(label == 'Annuler' OR label == 'Cancel') AND identifier != 'signin.cancel'"
                )
            ).firstMatch
        }
        guard cancelButton.exists else {
            XCTFail(
                "no Annuler or Cancel: \(searched.buttons.allElementsBoundByIndex.map(\.label))")
            return
        }
        cancelButton.tap()

        let sheetExists = app.descendants(matching: .any)["signin.sheet"].firstMatch.waitForExistence(timeout: 10)
        XCTAssertTrue(sheetExists)
        let startEnabled = eventually { start.isEnabled }
        XCTAssertTrue(startEnabled, "signin.start enabled")
        let errorExists = app.staticTexts["signin.error"].exists
        XCTAssertFalse(errorExists)
        logCheck(
            "A4",
            "after cancel: sheet=\(sheetExists) start.enabled=\(startEnabled) signin.error=\(errorExists)")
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

    /// Sign out forgets the kept replies: offline afterwards, Compétitions has no copy to show.
    @MainActor
    func testSignOutForgetsSavedReplies() throws {
        let online = launch()
        XCTAssertTrue(row(online, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        openTab(online, "tab.settings")
        let signOut = online.buttons["settings.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10))
        signOut.tap()
        let cancel = online.buttons["signin.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        cancel.tap()
        online.terminate()
        let app = launch(["-ui-testing-offline"])
        XCTAssertTrue(element(app, "load.error").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Pas de connexion Internet."].exists)
        XCTAssertFalse(element(app, "offline.banner").exists)
        XCTAssertFalse(row(app, "meets.row", "Omnium de Sainte-Ondine 2026").exists)
    }

    /// Signed out (every fixture request gets a 401), "Explorer avec des données d'exemple" opens the
    /// tabs on the sample replies bundled in the app, with the sample label, and Réglages has the
    /// privacy and support links. "Quitter les données d'exemple" brings the sign-in sheet back. The
    /// four screenshots are the cycle's proof.
    @MainActor
    func testSampleDataWithoutSignIn() throws {
        let app = launch(["-ui-testing-signed-out"])
        let sample = app.buttons["signin.sample"]
        XCTAssertTrue(sample.waitForExistence(timeout: 10))
        XCTAssertEqual(sample.label, "Explorer avec des données d'exemple")
        shot(app, "fr", "sample-01-signin")
        sample.tap()

        XCTAssertTrue(row(app, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        XCTAssertTrue(row(app, "sample.label", "Données d'exemple").waitForExistence(timeout: 10))
        XCTAssertTrue(eventually { !app.buttons["signin.cancel"].exists }, "sign-in sheet closed")
        shot(app, "fr", "sample-02-meets")

        openTab(app, "tab.calendar")
        XCTAssertTrue(row(app, "calendar.row", "Invitation de Noël de Sainte-Ondine").waitForExistence(timeout: 10))
        XCTAssertTrue(row(app, "sample.label", "Données d'exemple").waitForExistence(timeout: 10))

        openTab(app, "tab.settings")
        let leave = app.buttons["settings.leaveSample"]
        XCTAssertTrue(leave.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["settings.signOut"].exists)
        XCTAssertTrue(row(app, "sample.label", "Données d'exemple").waitForExistence(timeout: 10))
        shot(app, "fr", "sample-03-settings")

        let support = element(app, "settings.support")
        for _ in 0..<4 where !support.exists { app.swipeUp() }
        XCTAssertTrue(support.exists)
        XCTAssertTrue(element(app, "settings.privacyPolicy").exists)
        shot(app, "fr", "sample-04-links")

        for _ in 0..<4 { app.swipeDown() }
        XCTAssertTrue(leave.waitForExistence(timeout: 10))
        leave.tap()
        XCTAssertTrue(app.buttons["signin.sample"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["signin.cancel"].exists)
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

    /// Athlètes, a followed diver, then the newest result: three taps. The followed merged id …09
    /// shows as Alice once the reply's `merged` map replaces it.
    @MainActor
    func testThreeTapsReachTheNewestResult() throws {
        let app = launch(follows: [UITestData.mergedAlice, UITestData.hugo])
        openTab(app, "tab.athletes")
        let alice = row(app, "athletes.followed", "COURVILLE, Alice")
        XCTAssertTrue(alice.waitForExistence(timeout: 10))
        XCTAssertTrue(row(app, "athletes.followed", "LANCTÔT, Hugo").exists)
        alice.tap()
        let newest = element(app, "athlete.result")
        XCTAssertTrue(newest.waitForExistence(timeout: 10))
        XCTAssertTrue(newest.label.contains("Filles 13-14 1\u{00A0}m Finale"), newest.label)
        newest.tap()
        XCTAssertTrue(row(app, "entry.dive", "103B").waitForExistence(timeout: 10))
    }

    /// A followed diver with no visible result (an id no fixture has): once the reply has loaded,
    /// Athlètes shows no Suivis section, and Réglages says no diver is followed.
    @MainActor
    func testFollowedWithNoVisibleResult() throws {
        let app = launch(follows: ["00000000-0000-4000-8000-0000000000ff"])
        openTab(app, "tab.athletes")
        XCTAssertTrue(app.textFields["athletes.search"].waitForExistence(timeout: 10))
        XCTAssertTrue(eventually { !text(app, "Suivis").exists }, "the Suivis heading is hidden")
        XCTAssertFalse(element(app, "athletes.followed").exists)
        openTab(app, "tab.settings")
        XCTAssertTrue(app.staticTexts["settings.noFollowed"].waitForExistence(timeout: 10))
    }

    /// Compétitions, a meet, an event, an entry: the sex filter, the rank tags, the struck scores.
    @MainActor
    func testMeetEventAndDives() throws {
        let app = launch()
        let meet = row(app, "meets.row", "Omnium de Sainte-Ondine 2026")
        XCTAssertTrue(meet.waitForExistence(timeout: 10))
        meet.tap()
        let girls = row(app, "meet.event", "Filles 13-14 1\u{00A0}m Finale")
        XCTAssertTrue(girls.waitForExistence(timeout: 10))
        XCTAssertTrue(row(app, "meet.event", "Mixte Open Synchro 3\u{00A0}m Finale").exists)
        app.buttons["Mixte"].tap()
        XCTAssertTrue(eventually { !girls.exists }, "the girls' event is hidden by Mixte")
        XCTAssertTrue(row(app, "meet.event", "Mixte Open Synchro 3\u{00A0}m Finale").exists)
        app.buttons["Toutes"].tap()
        XCTAssertTrue(girls.waitForExistence(timeout: 10))
        girls.tap()
        let first = row(app, "event.row", "COURVILLE, Alice")
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        XCTAssertTrue(first.label.contains("78.20"), first.label)
        XCTAssertTrue(row(app, "event.row", "Visiteur").exists)
        XCTAssertTrue(row(app, "event.row", "Hors concours").exists)
        first.tap()
        XCTAssertTrue(row(app, "entry.dive", "103B").waitForExistence(timeout: 10))
        XCTAssertTrue(row(app, "entry.dive", "Non exécuté").exists)
        XCTAssertTrue(row(app, "entry.dive", "ne compte pas").exists)
        let summary = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Rang final\u{00A0}: 1"))
            .firstMatch
        XCTAssertTrue(summary.exists)
    }

    private static let omnium = "Omnium de Sainte-Ondine 2026"
    private static let valDesHerons = "Invitation d'automne de Val-des-Hérons 2025"
    private static let championnat = "Championnat régional d'hiver"
    private static let standingsNoteFr = "Le livret ne donne que le classement final de cette épreuve."
    private static let standingsNoteEn = "The booklet prints only the final standings for this event."

    /// Scrolls the list until `target` shows: from the top down, as a long list only builds the rows
    /// near the screen.
    @MainActor
    private func reveal(_ app: XCUIApplication, _ target: XCUIElement) {
        func ready() -> Bool { target.exists && target.isHittable }
        _ = target.waitForExistence(timeout: 5)
        if ready() { return }
        for _ in 0..<8 where !ready() { app.swipeDown() }
        for _ in 0..<8 where !ready() { app.swipeUp() }
        XCTAssertTrue(ready(), "\(target) is not on screen")
    }

    @MainActor
    private func tapRow(_ app: XCUIApplication, _ id: String, _ text: String) {
        let target = row(app, id, text)
        reveal(app, target)
        target.tap()
    }

    @MainActor
    private func assertAbove(_ upper: XCUIElement, _ lower: XCUIElement, _ message: String) {
        XCTAssertTrue(upper.exists && lower.exists, "\(message): missing")
        XCTAssertLessThan(upper.frame.minY, lower.frame.minY, message)
    }

    /// Sample mode: in the Omnium's girls' 1 m final, Alice's row opens her dives, and the rows of
    /// Chloé (a visitor) and Zoé (exhibition), which have no dives, open the diver's page.
    @MainActor
    func testSampleEventRowsOpenDivesOrAthlete() throws {
        let app = launchSample()
        openEvent(app, meet: Self.omnium, event: "Filles 13-14 1\u{00A0}m Finale")
        let alice = row(app, "event.row", "COURVILLE, Alice")
        let chloe = row(app, "event.row", "VERVILLE, Chloé")
        let zoe = row(app, "event.row", "BOISJOLI, Zoé")
        XCTAssertTrue(alice.waitForExistence(timeout: 10))
        XCTAssertTrue(alice.label.contains("78.20"), alice.label)
        XCTAssertTrue(chloe.exists)
        XCTAssertTrue(chloe.label.contains("70.35") && chloe.label.contains("Visiteur"), chloe.label)
        XCTAssertTrue(zoe.exists)
        XCTAssertTrue(zoe.label.contains("55.00") && zoe.label.contains("Hors concours"), zoe.label)
        XCTAssertFalse(element(app, "event.standingsNote").exists)
        shot(app, "fr", "sample-event-omnium")

        alice.tap()
        XCTAssertTrue(row(app, "entry.dive", "103B").waitForExistence(timeout: 10))
        back(app)
        chloe.tap()
        XCTAssertTrue(app.navigationBars["VERVILLE, Chloé"].waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "entry.dive").exists)
        back(app)
        zoe.tap()
        XCTAssertTrue(app.navigationBars["BOISJOLI, Zoé"].waitForExistence(timeout: 10))
    }

    /// Sample mode: an event whose every entry is printed only in the final standings shows the
    /// booklet's note, in French and in English, and each of its rows (Chloé, Alice, Hugo) opens the
    /// diver's page, never the dives.
    @MainActor
    func testSampleStandingsOnlyEvents() throws {
        let cases = [
            ("fr", Self.standingsNoteFr, "Filles 13-14 3\u{00A0}m Préliminaires", "Hommes Open 3\u{00A0}m Finale"),
            ("en", Self.standingsNoteEn, "Girls 13-14 3\u{00A0}m Prelims", "Men Open 3\u{00A0}m Final"),
        ]
        for (language, note, valEvent, champEvent) in cases {
            var app = launchSample(language: language)
            openEvent(app, meet: Self.valDesHerons, event: valEvent)
            let noteText = element(app, "event.standingsNote")
            XCTAssertTrue(noteText.waitForExistence(timeout: 10), "\(language) note")
            XCTAssertEqual(noteText.label, note)
            let chloe = row(app, "event.row", "VERVILLE, Chloé")
            let alice = row(app, "event.row", "COURVILLE, Alice")
            XCTAssertTrue(chloe.exists && alice.exists)
            XCTAssertTrue(chloe.label.contains("200.50") && chloe.label.contains("CAVH"), chloe.label)
            XCTAssertTrue(alice.label.contains("190.15") && alice.label.contains("CAVH"), alice.label)
            assertAbove(noteText, chloe, "\(language): the note is above Chloé")
            assertAbove(chloe, alice, "\(language): Chloé is above Alice")
            shot(app, language, "sample-event-standings")
            chloe.tap()
            XCTAssertTrue(app.navigationBars["VERVILLE, Chloé"].waitForExistence(timeout: 10))
            XCTAssertFalse(element(app, "entry.dive").exists)
            back(app)
            XCTAssertTrue(alice.waitForExistence(timeout: 10), "\(language): Alice's row after back")
            alice.tap()
            XCTAssertTrue(app.navigationBars["COURVILLE, Alice"].waitForExistence(timeout: 10))
            XCTAssertFalse(element(app, "entry.dive").exists)
            app.terminate()

            app = launchSample(language: language)
            openEvent(app, meet: Self.championnat, event: champEvent)
            let champNote = element(app, "event.standingsNote")
            XCTAssertTrue(champNote.waitForExistence(timeout: 10), "\(language) championnat note")
            XCTAssertEqual(champNote.label, note)
            let hugo = row(app, "event.row", "LANCTÔT, Hugo")
            XCTAssertTrue(hugo.exists)
            XCTAssertTrue(hugo.label.contains("312.45") && hugo.label.contains("CPSO"), hugo.label)
            assertAbove(champNote, hugo, "\(language): the note is above Hugo")
            shot(app, language, "sample-event-championnat")
            hugo.tap()
            XCTAssertTrue(app.navigationBars["LANCTÔT, Hugo"].waitForExistence(timeout: 10))
            XCTAssertFalse(element(app, "entry.dive").exists)
            app.terminate()
        }
    }

    /// Fixture mode with the entry reply replaced by the standings-only one: the entry screen shows
    /// the booklet's note where the dives would be.
    @MainActor
    func testEntryStandingsOnlyNote() throws {
        let folder = FileManager.default.temporaryDirectory
            .appending(path: "diveten-standings-\(UUID().uuidString)")
        standingsFolder = folder
        try FileManager.default.copyItem(at: URL(filePath: UITestData.fixtures), to: folder)
        try FileManager.default.removeItem(at: folder.appending(path: "entry.json"))
        try FileManager.default.copyItem(
            at: folder.appending(path: "entry-standings.json"), to: folder.appending(path: "entry.json"))

        let app = launch(fixtures: folder.path(percentEncoded: false))
        openEvent(app, meet: Self.omnium, event: "Filles 13-14 1\u{00A0}m Finale")
        let first = element(app, "event.row")
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        first.tap()
        let note = element(app, "entry.standingsNote")
        XCTAssertTrue(note.waitForExistence(timeout: 10), "entry.standingsNote")
        XCTAssertEqual(note.label, Self.standingsNoteFr)
        XCTAssertTrue(app.navigationBars["VERVILLE, Chloé"].exists)
        func contains(_ text: String) -> Bool {
            app.descendants(matching: .any)
                .matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.exists
        }
        XCTAssertTrue(contains("Filles 13-14 3\u{00A0}m Préliminaires"))
        XCTAssertTrue(contains("Rang final\u{00A0}: 2 — 200.50"))
        XCTAssertTrue(row(app, "club.link", "CAVH").exists)
        XCTAssertFalse(element(app, "entry.dive").exists)
        shot(app, "fr", "entry-standings")
    }

    /// Opens Alice's page from the Omnium's girls' 1 m final, through her entry's diver link.
    @MainActor
    private func openSampleAlice(_ app: XCUIApplication, event: String) {
        openEvent(app, meet: Self.omnium, event: event)
        tapRow(app, "event.row", "COURVILLE, Alice")
        tapRow(app, "entry.diver", "COURVILLE, Alice")
        XCTAssertTrue(element(app, "athlete.view").waitForExistence(timeout: 10), "athlete.view")
    }

    /// Sample mode, Alice: by meet (today's list) her 1 m result opens its dives and her 3 m result,
    /// printed only in the final standings, opens its event; by board shows her best totals, then a
    /// section per board, and each row opens what the same result opens by meet.
    @MainActor
    func testSampleAthleteByBoard() throws {
        let m1 = "1\u{00A0}m"
        let m3 = "3\u{00A0}m"
        let event3 = "Filles 13-14 3\u{00A0}m Préliminaires"
        let app = launchSample()
        openSampleAlice(app, event: "Filles 13-14 1\u{00A0}m Finale")
        XCTAssertTrue(app.buttons["Par compétition"].isSelected)
        tapRow(app, "athlete.result", m1)
        XCTAssertTrue(row(app, "entry.dive", "103B").waitForExistence(timeout: 10))
        back(app)
        tapRow(app, "athlete.result", m3)
        XCTAssertTrue(app.navigationBars[event3].waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "event.standingsNote").waitForExistence(timeout: 10))
        back(app)

        app.buttons["Par tremplin"].tap()
        XCTAssertTrue(text(app, "Meilleurs totaux").waitForExistence(timeout: 10))
        let best = app.descendants(matching: .any).matching(identifier: "athlete.best")
        XCTAssertTrue(eventually { best.count == 2 }, "best totals: \(best.count)")
        let bestOne = best.element(boundBy: 0)
        let bestThree = best.element(boundBy: 1)
        for part in ["\(m1) · 13-14", "78.20", Self.omnium] {
            XCTAssertTrue(bestOne.label.contains(part), "\(part) in \(bestOne.label)")
        }
        for part in ["\(m3) · 13-14", "Préliminaires", "190.15", Self.valDesHerons] {
            XCTAssertTrue(bestThree.label.contains(part), "\(part) in \(bestThree.label)")
        }
        assertAbove(bestOne, bestThree, "best totals in board order")
        assertAbove(bestThree, text(app, m1), "the 1 m section is below the best totals")
        assertAbove(text(app, m1), text(app, m3), "the 1 m section is above the 3 m section")
        shot(app, "fr", "athlete-board-alice")
        let boardRows = app.descendants(matching: .any).matching(identifier: "athlete.boardResult")
        for _ in 0..<4 where boardRows.count < 2 { app.swipeUp() }
        XCTAssertEqual(boardRows.count, 2)

        tapRow(app, "athlete.best", "78.20")
        XCTAssertTrue(row(app, "entry.dive", "103B").waitForExistence(timeout: 10))
        back(app)
        tapRow(app, "athlete.best", "190.15")
        XCTAssertTrue(app.navigationBars[event3].waitForExistence(timeout: 10))
        back(app)
        tapRow(app, "athlete.boardResult", "78.20")
        XCTAssertTrue(row(app, "entry.dive", "103B").waitForExistence(timeout: 10))
        back(app)
        tapRow(app, "athlete.boardResult", "190.15")
        XCTAssertTrue(app.navigationBars[event3].waitForExistence(timeout: 10))
        app.terminate()

        let english = launchSample(language: "en")
        openSampleAlice(english, event: "Girls 13-14 1\u{00A0}m Final")
        XCTAssertTrue(english.buttons["By meet"].isSelected)
        XCTAssertTrue(english.buttons["By board"].exists)
        english.buttons["By board"].tap()
        XCTAssertTrue(text(english, "Best totals").waitForExistence(timeout: 10))
        let bestEn = row(english, "athlete.best", "190.15")
        XCTAssertTrue(bestEn.waitForExistence(timeout: 10))
        XCTAssertTrue(bestEn.label.contains("Prelims"), bestEn.label)
        shot(english, "en", "athlete-board-alice")
    }

    /// Sample mode, Chloé: neither of her results has dives, so each opens its event, by meet and by
    /// board.
    @MainActor
    func testSampleStandingsOnlyResultsOpenTheirEvent() throws {
        let event1 = "Filles 13-14 1\u{00A0}m Finale"
        let event3 = "Filles 13-14 3\u{00A0}m Préliminaires"
        let app = launchSample()
        openEvent(app, meet: Self.omnium, event: event1)
        tapRow(app, "event.row", "VERVILLE, Chloé")
        XCTAssertTrue(element(app, "athlete.view").waitForExistence(timeout: 10))

        func check(_ id: String) {
            tapRow(app, id, "70.35")
            XCTAssertTrue(app.navigationBars[event1].waitForExistence(timeout: 10), "\(id) 70.35")
            XCTAssertFalse(element(app, "entry.dive").exists)
            back(app)
            tapRow(app, id, "200.50")
            XCTAssertTrue(app.navigationBars[event3].waitForExistence(timeout: 10), "\(id) 200.50")
            XCTAssertTrue(element(app, "event.standingsNote").waitForExistence(timeout: 10))
            XCTAssertFalse(element(app, "entry.dive").exists)
            back(app)
        }
        check("athlete.result")
        app.buttons["Par tremplin"].tap()
        XCTAssertTrue(text(app, "Meilleurs totaux").waitForExistence(timeout: 10))
        shot(app, "fr", "athlete-board-chloe")
        check("athlete.best")
        check("athlete.boardResult")
    }

    /// Sample mode: the meets list sorted by dates has a heading per month, undated meets last;
    /// sorted by name it has none.
    @MainActor
    func testSampleMeetsByMonth() throws {
        let app = launchSample()
        func order(_ items: [XCUIElement], _ message: String) {
            XCTAssertTrue(items.allSatisfy { $0.exists }, "\(message): missing \(items.map(\.label))")
            let ys = items.map { $0.frame.minY }
            XCTAssertEqual(ys, ys.sorted(), message)
        }
        let omnium = row(app, "meets.row", Self.omnium)
        let val = row(app, "meets.row", Self.valDesHerons)
        let champ = row(app, "meets.row", Self.championnat)
        XCTAssertTrue(text(app, "Février 2026").waitForExistence(timeout: 10))
        order(
            [text(app, "Février 2026"), omnium, text(app, "Novembre 2025"), val, text(app, "Date inconnue"), champ],
            "newest first")
        shot(app, "fr", "meets-month-desc")

        element(app, "meets.sort").tap()
        app.buttons["Croissant"].tap()
        XCTAssertTrue(eventually { text(app, "Novembre 2025").frame.minY < text(app, "Février 2026").frame.minY })
        order(
            [text(app, "Novembre 2025"), val, text(app, "Février 2026"), omnium, text(app, "Date inconnue"), champ],
            "oldest first")
        shot(app, "fr", "meets-month-asc")

        element(app, "meets.sort").tap()
        app.buttons["Compétition"].tap()
        XCTAssertTrue(eventually { !element(app, "meets.month").exists }, "no heading when sorted by name")
        shot(app, "fr", "meets-by-name")
        app.terminate()

        let english = launchSample(language: "en")
        XCTAssertTrue(text(english, "February 2026").waitForExistence(timeout: 10))
        order(
            [text(english, "February 2026"), text(english, "November 2025"), text(english, "Date unknown")],
            "English headings")
        shot(english, "en", "meets-month-desc")
    }

    /// Sample mode: the level chips under the search field, Toutes first and chosen; Régional keeps
    /// only Championnat régional d'hiver under "Date inconnue", Provincial shows the empty text, and
    /// Toutes brings the three meets back. In English the chips and the tag read the web's words.
    @MainActor
    func testSampleMeetLevels() throws {
        let ids = ["all", "regional", "provincial", "national", "international"]
        func checkChips(_ app: XCUIApplication, _ labels: [String], selected: String, _ message: String) {
            let chips = ids.map { app.buttons["meets.level.\($0)"] }
            XCTAssertTrue(chips.allSatisfy { $0.waitForExistence(timeout: 10) }, "\(message): chips")
            XCTAssertEqual(chips.map(\.label), labels, "\(message): labels")
            let xs = chips.map { $0.frame.minX }
            XCTAssertEqual(xs, xs.sorted(), "\(message): left to right")
            XCTAssertTrue(
                eventually { chips.map(\.isSelected) == ids.map { $0 == selected } },
                "\(message): only \(selected) selected, got \(chips.map(\.isSelected))")
            logCheck(
                "A2",
                "\(message) chips left to right: "
                    + chips.map { "\($0.label) selected=\($0.isSelected) x=\(Int($0.frame.minX))" }
                    .joined(separator: ", "))
        }
        func headings(_ app: XCUIApplication) -> [String] {
            app.staticTexts.matching(identifier: "meets.month").allElementsBoundByIndex
                .sorted { $0.frame.minY < $1.frame.minY }
                .map { $0.label.lowercased() }
        }
        func logList(_ app: XCUIApplication, _ step: String) {
            let shownHeadings = app.staticTexts.matching(identifier: "meets.month").allElementsBoundByIndex
                .sorted { $0.frame.minY < $1.frame.minY }
                .map(\.label)
            let shownMeets = [Self.omnium, Self.valDesHerons, Self.championnat]
                .map { row(app, "meets.row", $0) }
                .filter(\.exists)
                .sorted { $0.frame.minY < $1.frame.minY }
                .map(\.label)
            logCheck(
                "A2",
                "\(step) headings: \(shownHeadings.joined(separator: " | ")); meet rows: \(shownMeets.joined(separator: " || "))")
        }
        let allHeadings = ["février 2026", "novembre 2025", "date inconnue"]

        let app = launchSample()
        let levels = element(app, "meets.levels")
        XCTAssertTrue(levels.waitForExistence(timeout: 10), "meets.levels")
        logCheck("A2", "fr row \"meets.levels\" label: \(levels.label)")
        XCTAssertEqual(levels.label, "Filtrer par niveau")
        checkChips(app, ["Toutes", "Régional", "Provincial", "National", "International"], selected: "all", "fr")
        let omnium = row(app, "meets.row", Self.omnium)
        let val = row(app, "meets.row", Self.valDesHerons)
        let champ = row(app, "meets.row", Self.championnat)
        XCTAssertTrue(champ.waitForExistence(timeout: 10) && omnium.exists && val.exists, "three meets")
        logList(app, "fr start")
        XCTAssertEqual(headings(app), allHeadings)
        XCTAssertTrue(champ.label.contains("Régional"), champ.label)
        XCTAssertFalse(omnium.label.contains("Régional"), omnium.label)
        XCTAssertFalse(val.label.contains("Régional"), val.label)
        shot(app, "fr", "levels-all")

        app.buttons["meets.level.regional"].tap()
        checkChips(app, ["Toutes", "Régional", "Provincial", "National", "International"], selected: "regional", "fr régional")
        XCTAssertTrue(eventually { !omnium.exists && !val.exists }, "only the regional meet")
        logList(app, "fr régional")
        XCTAssertTrue(champ.exists, "championnat stays")
        XCTAssertEqual(headings(app), ["date inconnue"])
        shot(app, "fr", "levels-regional")

        app.buttons["meets.level.provincial"].tap()
        checkChips(app, ["Toutes", "Régional", "Provincial", "National", "International"], selected: "provincial", "fr provincial")
        XCTAssertTrue(text(app, "Aucune compétition trouvée.").waitForExistence(timeout: 10), "empty text")
        logCheck("A2", "fr provincial empty text \"Aucune compétition trouvée.\" shown=\(text(app, "Aucune compétition trouvée.").exists); any meets.row=\(element(app, "meets.row").exists)")
        logList(app, "fr provincial")
        XCTAssertFalse(element(app, "meets.row").exists, "no meet")
        XCTAssertEqual(headings(app), [])
        shot(app, "fr", "levels-provincial")

        app.buttons["meets.level.all"].tap()
        checkChips(app, ["Toutes", "Régional", "Provincial", "National", "International"], selected: "all", "fr toutes")
        XCTAssertTrue(eventually { omnium.exists && val.exists && champ.exists }, "three meets again")
        logList(app, "fr toutes again")
        XCTAssertEqual(headings(app), allHeadings)
        app.terminate()

        let english = launchSample(language: "en")
        let enLevels = element(english, "meets.levels")
        XCTAssertTrue(enLevels.waitForExistence(timeout: 10), "en meets.levels")
        logCheck("A2", "en row \"meets.levels\" label: \(enLevels.label)")
        XCTAssertEqual(enLevels.label, "Filter by level")
        checkChips(english, ["All", "Regional", "Provincial", "National", "International"], selected: "all", "en")
        let enChamp = row(english, "meets.row", Self.championnat)
        XCTAssertTrue(enChamp.waitForExistence(timeout: 10))
        logList(english, "en all")
        XCTAssertTrue(enChamp.label.contains("Regional"), enChamp.label)
        XCTAssertFalse(row(english, "meets.row", Self.omnium).label.contains("Regional"))
        XCTAssertFalse(row(english, "meets.row", Self.valDesHerons).label.contains("Regional"))
        shot(english, "en", "levels-all")
    }

    /// Sample mode: searching "le" lists each diver with their club, as the web's search does; a row
    /// still opens the diver.
    @MainActor
    func testSampleSearchShowsClubs() throws {
        let app = launchSample()
        openTab(app, "tab.athletes")
        let search = app.textFields["athletes.search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("le\n")
        let alice = row(app, "athletes.result", "COURVILLE")
        let chloe = row(app, "athletes.result", "VERVILLE")
        XCTAssertTrue(alice.waitForExistence(timeout: 10), "alice")
        XCTAssertTrue(chloe.waitForExistence(timeout: 10), "chloe")
        let results = app.buttons.matching(identifier: "athletes.result").allElementsBoundByIndex
            .sorted { $0.frame.minY < $1.frame.minY }
        logCheck("A3", "athletes.result rows top to bottom: \(results.map(\.label).joined(separator: " | "))")
        logCheck("A3", "Alice row: identifier=\(alice.identifier) label=\(alice.label)")
        logCheck("A3", "Chloé row: identifier=\(chloe.identifier) label=\(chloe.label)")
        XCTAssertEqual(alice.label, "COURVILLE, Alice · CAVH")
        XCTAssertEqual(chloe.label, "VERVILLE, Chloé · PLPM")
        XCTAssertLessThan(alice.frame.minY, chloe.frame.minY, "Alice first")
        shot(app, "fr", "search-clubs")
        alice.tap()
        let follow = app.buttons["athlete.follow"]
        XCTAssertTrue(follow.waitForExistence(timeout: 10), "athlete.follow")
        let header = text(app, "COURVILLE, Alice")
        logCheck(
            "A3",
            "after tapping Alice: header \"COURVILLE, Alice\" exists=\(header.exists) label=\(header.exists ? header.label : "-"); "
                + "button athlete.follow exists=\(follow.exists) label=\(follow.exists ? follow.label : "-")")
        XCTAssertTrue(header.exists, "header")
    }

    /// Sample mode: a meet's header reads "dates · pool, city"; a meet with no pool, city or dates
    /// shows only "Date inconnue".
    @MainActor
    func testSampleMeetMetaLine() throws {
        let app = launchSample()
        let rowLabel = row(app, "meets.row", Self.omnium).label
        tapRow(app, "meets.row", Self.omnium)
        let header = element(app, "meet.header")
        XCTAssertTrue(header.waitForExistence(timeout: 10))
        let label = header.label
        XCTAssertTrue(label.hasSuffix(" · Centre aquatique de Sainte-Ondine, Sainte-Ondine"), label)
        let dates = (label.components(separatedBy: " · ").first ?? "")
            .replacingOccurrences(of: Self.omnium, with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: ", ").union(.whitespacesAndNewlines))
        XCTAssertTrue(!dates.isEmpty && rowLabel.contains(dates), "dates '\(dates)' in '\(rowLabel)' / '\(label)'")
        shot(app, "fr", "meet-meta-omnium")
        back(app)

        tapRow(app, "meets.row", Self.valDesHerons)
        let valHeader = element(app, "meet.header")
        XCTAssertTrue(valHeader.waitForExistence(timeout: 10))
        XCTAssertTrue(
            valHeader.label.hasSuffix(" · Piscine régionale de Val-des-Hérons, Val-des-Hérons"), valHeader.label)
        shot(app, "fr", "meet-meta-valdesherons")
        back(app)

        tapRow(app, "meets.row", Self.championnat)
        let champHeader = element(app, "meet.header")
        XCTAssertTrue(champHeader.waitForExistence(timeout: 10))
        XCTAssertTrue(champHeader.label.hasSuffix("Date inconnue"), champHeader.label)
        XCTAssertFalse(champHeader.label.contains(" · "), champHeader.label)
        shot(app, "fr", "meet-meta-championnat")
    }

    /// Calendrier on 2026-11-15: the upcoming dated meet, the undated one, then the past one.
    @MainActor
    func testCalendarOrder() throws {
        let app = launch()
        openTab(app, "tab.calendar")
        let upcoming = row(app, "calendar.row", "Invitation de Noël de Sainte-Ondine")
        let undated = row(app, "calendar.row", "Régionale de printemps")
        let past = row(app, "calendar.row", "Coupe d'automne de Val-des-Hérons")
        XCTAssertTrue(upcoming.waitForExistence(timeout: 10))
        XCTAssertTrue(undated.exists)
        XCTAssertTrue(past.exists)
        let pastHeader = text(app, "Déjà tenues")
        XCTAssertTrue(pastHeader.exists)
        XCTAssertLessThan(upcoming.frame.minY, undated.frame.minY)
        XCTAssertLessThan(undated.frame.minY, pastHeader.frame.minY)
        XCTAssertLessThan(pastHeader.frame.minY, past.frame.minY)
        XCTAssertTrue(undated.label.contains("Date à venir"), undated.label)
    }

    /// Calendrier on 2026-11-15, month view: it opens on December 2026, the Invitation marks 4, 5
    /// and 6 December, and the arrows stop at October and December (the season's meets and today).
    /// Then the list's search keeps only the meet that matches.
    @MainActor
    func testCalendarMonthAndSearch() throws {
        let app = launch()
        openTab(app, "tab.calendar")
        let invitation = row(app, "calendar.row", "Invitation de Noël de Sainte-Ondine")
        XCTAssertTrue(invitation.waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "calendar.view").exists)
        app.buttons["Mois"].tap()
        XCTAssertTrue(text(app, "décembre 2026").waitForExistence(timeout: 10))
        for date in ["4 décembre 2026", "5 décembre 2026", "6 décembre 2026"] {
            let cell = day(app, date)
            XCTAssertTrue(cell.exists, date)
            XCTAssertTrue(cell.isEnabled, date)
            XCTAssertTrue(cell.label.hasSuffix("1 compétition"), cell.label)
        }
        let empty = day(app, "3 décembre 2026")
        XCTAssertTrue(empty.exists)
        XCTAssertFalse(empty.isEnabled)
        XCTAssertTrue(empty.label.hasSuffix("aucune compétition"), empty.label)

        let previous = app.buttons["calendar.prevMonth"]
        let next = app.buttons["calendar.nextMonth"]
        XCTAssertFalse(next.isEnabled)
        previous.tap()
        XCTAssertTrue(text(app, "novembre 2026").waitForExistence(timeout: 10))
        previous.tap()
        XCTAssertTrue(text(app, "octobre 2026").waitForExistence(timeout: 10))
        XCTAssertFalse(previous.isEnabled)
        next.tap()
        next.tap()
        XCTAssertTrue(text(app, "décembre 2026").waitForExistence(timeout: 10))

        day(app, "5 décembre 2026").tap()
        XCTAssertTrue(eventually { self.day(app, "5 décembre 2026").isSelected }, "5 December is chosen")
        for _ in 0..<3 where !invitation.isHittable { app.swipeUp() }
        XCTAssertTrue(invitation.isHittable, "the Invitation under the grid")

        for _ in 0..<3 { app.swipeDown() }
        app.buttons["Liste"].tap()
        let search = app.textFields["calendar.search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("ondine\n")
        XCTAssertTrue(
            eventually { !self.row(app, "calendar.row", "Régionale de printemps").exists },
            "the undated meet is hidden")
        XCTAssertTrue(invitation.exists)
        XCTAssertFalse(row(app, "calendar.row", "Coupe d'automne de Val-des-Hérons").exists)
    }

    /// A day of the month grid, by the start of its VoiceOver label ("5 décembre 2026, …").
    @MainActor
    private func day(_ app: XCUIApplication, _ date: String) -> XCUIElement {
        app.buttons
            .matching(NSPredicate(format: "identifier == 'calendar.day' AND label BEGINSWITH %@", date + ","))
            .firstMatch
    }

    /// Follow on the diver's page, then unfollow in Réglages, which lists only that diver; back in
    /// Athlètes, the diver's page offers Suivre again.
    @MainActor
    func testFollowThenUnfollow() throws {
        let app = launch()
        openTab(app, "tab.athletes")
        let search = app.textFields["athletes.search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("le\n")
        let result = row(app, "athletes.result", "COURVILLE, Alice")
        XCTAssertTrue(result.waitForExistence(timeout: 10))
        result.tap()
        let follow = app.buttons["athlete.follow"]
        XCTAssertTrue(follow.waitForExistence(timeout: 10))
        XCTAssertTrue(follow.label.contains("Suivre"), follow.label)
        follow.tap()
        XCTAssertTrue(eventually { follow.label.contains("Ne plus suivre") }, follow.label)
        openTab(app, "tab.settings")
        let unfollow = app.buttons["settings.unfollow"]
        XCTAssertTrue(unfollow.waitForExistence(timeout: 10))
        XCTAssertTrue(unfollow.label.contains("COURVILLE, Alice"), unfollow.label)
        XCTAssertEqual(app.buttons.matching(identifier: "settings.unfollow").count, 1)
        unfollow.tap()
        XCTAssertTrue(app.staticTexts["settings.noFollowed"].waitForExistence(timeout: 10))
        openTab(app, "tab.athletes")
        XCTAssertTrue(eventually { follow.label.contains("Suivre") }, follow.label)
    }

    /// Offline: Compétitions shows the reply the run before kept, under the offline line; a meet
    /// never opened shows the offline error with Réessayer right under the sentence.
    @MainActor
    func testOfflineShowsTheSavedReply() throws {
        let online = launch()
        XCTAssertTrue(row(online, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        online.terminate()
        let app = launch(["-ui-testing-offline"])
        let meet = row(app, "meets.row", "Omnium de Sainte-Ondine 2026")
        XCTAssertTrue(meet.waitForExistence(timeout: 10))
        let banner = element(app, "offline.banner")
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertTrue(banner.label.contains("Affiché hors ligne"), banner.label)
        meet.tap()
        XCTAssertTrue(element(app, "load.error").waitForExistence(timeout: 10))
        let sentence = app.staticTexts["Pas de connexion Internet."]
        XCTAssertTrue(sentence.exists)
        let retry = app.buttons["load.retry"]
        XCTAssertTrue(retry.exists)
        XCTAssertGreaterThanOrEqual(retry.frame.minY, sentence.frame.maxY, "Réessayer is under the sentence")
        XCTAssertLessThan(retry.frame.minY - sentence.frame.maxY, 80, "Réessayer is right under the sentence")
    }

    /// Offline, name search reads the diver list the app saved when Athlètes opened online: the line
    /// with the list's date above the matches in the list's order; a search with no match says so
    /// under the line. The list stays for an English launch.
    @MainActor
    func testOfflineSearchFromSavedList() throws {
        let online = launch()
        openTab(online, "tab.athletes")
        searchFor(online, "le", clear: "Effacer la recherche")
        XCTAssertTrue(row(online, "athletes.result", "COURVILLE, Alice").waitForExistence(timeout: 10))
        XCTAssertTrue(row(online, "athletes.result", "VERVILLE, Chloé").waitForExistence(timeout: 10))
        XCTAssertFalse(element(online, "athletes.offlineNote").exists, "the server's answer has no offline line")
        online.terminate()

        let app = launch(["-ui-testing-offline"])
        openTab(app, "tab.athletes")
        searchFor(app, "le", clear: "Effacer la recherche")
        let note = element(app, "athletes.offlineNote")
        XCTAssertTrue(note.waitForExistence(timeout: 10), "athletes.offlineNote")
        let frRows = try waitForResultRows(
            app, labels: ["COURVILLE, Alice · CAVH", "VERVILLE, Chloé · PLPM"])
        logCheck("A2", "fr le: line \"\(note.label)\"; rows top to bottom: \(frRows.map(\.label).joined(separator: " | "))")
        XCTAssertEqual(note.label, "Recherche hors ligne, liste du 15 novembre 2026")
        let firstRow = try XCTUnwrap(frRows.first?.frame.minY)
        XCTAssertLessThan(note.frame.minY, firstRow, "the line is above the rows")
        shot(app, "fr", "offline-search")

        searchFor(app, "chloé", clear: "Effacer la recherche")
        let chloeRows = try waitForResultRows(app, labels: ["VERVILLE, Chloé · PLPM"])
        logCheck("A2", "fr chloé: rows \(chloeRows.map(\.label).joined(separator: " | "))")

        searchFor(app, "zz", clear: "Effacer la recherche")
        let none = text(app, "Aucun athlète trouvé.")
        XCTAssertTrue(none.waitForExistence(timeout: 10), "zz: Aucun athlète trouvé.")
        let zzRows = try waitForResultRows(app, labels: [])
        let zzNote = element(app, "athletes.offlineNote")
        XCTAssertTrue(zzNote.exists, "zz: the line")
        logCheck("A2", "fr zz: line \"\(zzNote.label)\"; text \"\(none.label)\"; rows \(zzRows.count)")
        XCTAssertEqual(zzNote.label, "Recherche hors ligne, liste du 15 novembre 2026")
        app.terminate()

        let english = launch(["-ui-testing-offline"], language: "en")
        openTab(english, "tab.athletes")
        searchFor(english, "le", clear: "Clear search")
        let enNote = element(english, "athletes.offlineNote")
        XCTAssertTrue(enNote.waitForExistence(timeout: 10), "athletes.offlineNote in English")
        let enRows = try waitForResultRows(
            english, labels: ["COURVILLE, Alice · CAVH", "VERVILLE, Chloé · PLPM"])
        logCheck("A2", "en le: line \"\(enNote.label)\"; rows top to bottom: \(enRows.map(\.label).joined(separator: " | "))")
        XCTAssertEqual(enNote.label, "Offline search, list from November 15, 2026")
        shot(english, "en", "offline-search")
    }

    /// Offline with no diver list on the device, name search only says to open Athlètes once while
    /// online: after Sign out, which deletes the list, and after an online launch that never opened
    /// Athlètes.
    @MainActor
    func testOfflineSearchWithoutList() throws {
        let online = launch()
        openTab(online, "tab.athletes")
        XCTAssertTrue(online.textFields["athletes.search"].waitForExistence(timeout: 10))
        openTab(online, "tab.settings")
        let signOut = online.buttons["settings.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10))
        signOut.tap()
        let cancel = online.buttons["signin.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        cancel.tap()
        online.terminate()

        let app = launch(["-ui-testing-offline"])
        openTab(app, "tab.athletes")
        searchFor(app, "le", clear: "Effacer la recherche")
        let missing = element(app, "athletes.offlineMissing")
        XCTAssertTrue(missing.waitForExistence(timeout: 10), "athletes.offlineMissing")
        logCheck(
            "A3",
            "fr le after Sign out: \"\(missing.label)\"; rows \(app.buttons.matching(identifier: "athletes.result").count); "
                + "load.retry exists=\(app.buttons["load.retry"].exists)")
        XCTAssertEqual(
            missing.label, "Recherche hors ligne indisponible\u{00A0}: ouvrez Athlètes une fois en ligne sur cet appareil.")
        XCTAssertFalse(element(app, "athletes.result").exists, "no result row")
        XCTAssertFalse(app.buttons["load.retry"].exists, "no Réessayer")
        XCTAssertFalse(text(app, "Aucun athlète trouvé.").exists, "no empty-list text")
        shot(app, "fr", "offline-missing")
        app.terminate()

        let fresh = launch()
        XCTAssertTrue(row(fresh, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        fresh.terminate()
        let english = launch(["-ui-testing-offline"], language: "en")
        openTab(english, "tab.athletes")
        searchFor(english, "le", clear: "Clear search")
        let enMissing = element(english, "athletes.offlineMissing")
        XCTAssertTrue(enMissing.waitForExistence(timeout: 10), "athletes.offlineMissing in English")
        logCheck("A3", "en le after an online launch without Athletes: \"\(enMissing.label)\"")
        XCTAssertEqual(enMissing.label, "Offline search is not ready: open Athletes once while online on this device.")
        XCTAssertFalse(element(english, "athletes.result").exists, "no result row in English")
        XCTAssertFalse(english.buttons["load.retry"].exists, "no Retry in English")
    }

    /// English: the tabs, the meet page's events and filter, the calendar's sections and Réglages.
    @MainActor
    func testEnglishScreens() throws {
        let app = launch(language: "en")
        XCTAssertTrue(eventually { meetsLabel(app) == "Meets" }, "meets tab in English")
        let meet = row(app, "meets.row", "Omnium de Sainte-Ondine 2026")
        XCTAssertTrue(meet.waitForExistence(timeout: 10))
        meet.tap()
        XCTAssertTrue(row(app, "meet.event", "Girls 13-14 1\u{00A0}m Final").waitForExistence(timeout: 10))
        for word in ["All", "Girls", "Boys", "Mixed"] {
            XCTAssertTrue(app.buttons[word].exists, word)
        }
        openTab(app, "tab.calendar")
        XCTAssertTrue(text(app, "Upcoming").waitForExistence(timeout: 10))
        XCTAssertTrue(text(app, "Past").exists)
        openTab(app, "tab.settings")
        XCTAssertTrue(text(app, "Followed divers").waitForExistence(timeout: 10))
        let noFollowed = app.staticTexts["settings.noFollowed"]
        XCTAssertTrue(noFollowed.exists)
        XCTAssertEqual(
            noFollowed.label, "You don't follow any divers yet. Find an athlete and tap Follow on their page.")
    }
}
