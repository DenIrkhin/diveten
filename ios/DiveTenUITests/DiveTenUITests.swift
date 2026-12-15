import UIKit
import XCTest

/// The app on fixture data (Helpers.swift). Every test starts the app in French unless it says
/// otherwise.
final class DiveTenUITests: XCTestCase {
    private static let frenchLabels = ["Compétitions", "Calendrier", "Athlètes", "Clubs"]

    /// The temporary fixture folder of a test that changes a reply (`fixtureCopy`), removed after the test.
    private var fixtureFolder: URL?

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        if let fixtureFolder { try? FileManager.default.removeItem(at: fixtureFolder) }
        fixtureFolder = nil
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

    /// A temporary copy of the fixtures, removed after the test, for a test that changes a reply.
    @MainActor
    private func fixtureCopy(_ name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: "\(name)-\(UUID().uuidString)")
        fixtureFolder = folder
        try FileManager.default.copyItem(at: URL(filePath: UITestData.fixtures), to: folder)
        return folder
    }

    /// Rechercher's result rows from one snapshot, top to bottom, as (identifier, label): names, meets,
    /// clubs and calendar meets. A calendar meet counts once.
    @MainActor
    private func searchRows(_ app: XCUIApplication) throws -> [(id: String, label: String)] {
        let links: Set<String> = ["athletes.result", "search.meet", "search.club"]
        func collect(_ node: any XCUIElementSnapshot) -> [any XCUIElementSnapshot] {
            let keep = (links.contains(node.identifier) && node.elementType == .button)
                || node.identifier == "calendar.row"
            return (keep ? [node] : []) + node.children.flatMap(collect)
        }
        var seen = Set<String>()
        return collect(try app.snapshot())
            .sorted { $0.frame.minY < $1.frame.minY }
            .map { (id: $0.identifier, label: $0.label) }
            .filter { seen.insert("\($0.id)|\($0.label)").inserted }
    }

    /// The four tabs are in the web app's order with Rechercher last, each list tab opens its list, the
    /// gear opens Réglages, and Rechercher finds Alice.
    @MainActor
    func testTabsOpenTheirLists() throws {
        let app = launch()
        if isPhone {
            XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 10))
            XCTAssertTrue(
                eventually { tabBarLabels(app) == Self.frenchLabels + ["Rechercher"] },
                "tab labels: \(tabBarLabels(app))")
        } else {
            // iPad: the tabs on screen are in the web app's order, Rechercher last: top to bottom in the
            // sidebar (landscape), left to right in the bar at the top once the sidebar over the list is
            // closed (portrait). Tabs on one line share their top edge, so the order is (top, left). On
            // a narrow window the bar at the top shows only the tabs that fit and pages to the others,
            // so this reads the ones showing, with no paging; the loop below opens the others.
            var shown: [(id: String, element: XCUIElement)] = []
            XCTAssertTrue(
                eventually {
                    shown = UITestData.tabs.compactMap { id in sidebarTab(app, id).map { (id: id, element: $0.element) } }
                    return shown.count >= 2
                },
                "at least two tabs on screen")
            let places = shown.map { (top: Int($0.element.frame.minY.rounded()), left: $0.element.frame.minX) }
            let ordered = zip(places, places.dropFirst()).allSatisfy { a, b in
                a.top < b.top || (a.top == b.top && a.left < b.left)
            }
            logCheck("A2", "ipad tab order ids=\(shown.map { $0.id }) places=\(places.map { "(\($0.top),\(Int($0.left)))" })")
            XCTAssertTrue(ordered, "tab order: \(shown.map { $0.id }) \(places)")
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

        openSettings(app)
        let email = app.staticTexts["settings.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        XCTAssertEqual(email.label, "parent@example.com")
        closeSettings(app)

        searchFor(app, "le")
        XCTAssertTrue(row(app, "athletes.result", "COURVILLE, Alice").waitForExistence(timeout: 10))
    }

    /// A launch with no token opens on the welcome page, full screen with no tabs under it and no
    /// Cancel: the app name, the hint, Sign in and Explore with sample data, in French then English.
    @MainActor
    func testWelcomePageAtFirstLaunch() throws {
        let words = [
            ("fr", "Connectez-vous pour voir les résultats. Safari ouvre la connexion DiveTen\u{00A0}: utilisez une clé d'accès ou le code reçu par courriel.",
             "Se connecter", "Explorer avec des données d'exemple"),
            ("en", "Sign in to see meet results. Safari opens the DiveTen login: use a passkey or the code we email you.",
             "Sign in", "Explore with sample data"),
        ]
        for (language, hint, signIn, sample) in words {
            let app = launch(["-ui-testing-signin-cancel"], language: language)
            let start = app.buttons["signin.start"]
            XCTAssertTrue(start.waitForExistence(timeout: 10))
            let welcomeShown = element(app, "signin.welcome").exists
            let title = element(app, "signin.title").label
            let shownHint = element(app, "signin.hint").label
            let sampleLabel = app.buttons["signin.sample"].label
            let errorShown = app.staticTexts["signin.error"].exists
            let cancelCount = app.buttons.matching(NSPredicate(format: "label IN %@", ["Cancel", "Annuler"])).count
            let tabsShown = app.tabBars.firstMatch.exists
            let meetsTabShown = app.buttons["tab.meets"].exists
            XCTAssertTrue(welcomeShown)
            XCTAssertEqual(title, "DiveTen")
            XCTAssertEqual(shownHint, hint)
            XCTAssertEqual(start.label, signIn)
            XCTAssertEqual(sampleLabel, sample)
            XCTAssertFalse(errorShown)
            XCTAssertEqual(cancelCount, 0)
            XCTAssertFalse(tabsShown)
            XCTAssertFalse(meetsTabShown)
            let device = isPhone ? "diveten-iPhone" : "diveten-iPad"
            logCheck("A1", "\(device) \(language) title=\(title) start=\"\(start.label)\" sample=\"\(sampleLabel)\" cancel=\(cancelCount) tabs=\(tabsShown ? 1 : 0)")
            logCheck("A1", "\(device) \(language) welcome=\(welcomeShown) hint=\"\(shownHint)\" signin.error=\(errorShown) tab.meets=\(meetsTabShown)")
            shot(app, language, "welcome")
            app.terminate()
        }
    }

    /// Access ends the session: signed in with a token the test network refuses, the first load's
    /// 401 forgets it and brings back the welcome page; one tap on Sign in there signs in again and
    /// Compétitions shows its list.
    @MainActor
    func testExpiredTokenReturnsToWelcomeAndSignsIn() throws {
        let app = launch(["-ui-testing-signin-callback", "-ui-testing-token-expired"], language: "en")
        let start = app.buttons["signin.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "signin.welcome").exists)
        let expected = ["initial_token=present", "current_token=none", "exchange_requests=0"]
        XCTAssertTrue(eventually { expected.allSatisfy { signInProof(app).contains($0) } })
        let proof = signInProof(app)
        XCTAssertFalse(proof.contains("authenticated_requests=0 "))
        let errorShown = app.staticTexts["signin.error"].exists
        XCTAssertFalse(errorShown)
        let device = isPhone ? "diveten-iPhone" : "diveten-iPad"
        logCheck("A4", "\(device) after_401 welcome=yes \(proof) signin.error=\(errorShown)")
        start.tap()
        XCTAssertTrue(row(app, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "signin.welcome").exists)
        logCheck("A4", "\(device) taps=1 welcome=gone meets=\"Omnium de Sainte-Ondine 2026\"")
    }

    /// One tap on Sign in on the welcome page signs in: the stand-in for the browser session returns
    /// a fixed callback, the app trades its code for a fake token, the welcome page goes and
    /// Compétitions shows its list, and Réglages names the account the test network answers for that
    /// token, with Sign out and no "—".
    /// The real site is never opened (the seam is `AppModel.uiTestSignIn`).
    @MainActor
    func testSignInExchangesTheCallbackCode() throws {
        let app = launch(["-ui-testing-signin-callback"], language: "en")
        let start = app.buttons["signin.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10), "signin.start")
        _ = assertEnglishSignInLaunch(app, start)
        start.tap()
        XCTAssertTrue(row(app, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "signin.welcome").exists)
        let device = isPhone ? "diveten-iPhone" : "diveten-iPad"
        logCheck("A2", "\(device) taps=1 welcome=gone meets=\"Omnium de Sainte-Ondine 2026\"")
        openSettings(app)
        let email = app.staticTexts["settings.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10), "settings.email")
        XCTAssertEqual(email.label, "viewer@example.test")
        XCTAssertTrue(app.buttons["settings.signOut"].exists)
        XCTAssertFalse(app.staticTexts["—"].exists)
        logCheck("A6", "\(device) email=\(email.label) signOut=yes dash=no")
        shot(app, "en", "signed-in-settings")
    }

    /// Closing the browser session leaves the welcome page with no error.
    @MainActor
    func testSignInCancelLeavesTheWelcomePageWithoutError() throws {
        let app = launch(["-ui-testing-signin-cancel"], language: "en")
        let start = app.buttons["signin.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10), "signin.start")
        _ = assertEnglishSignInLaunch(app, start)
        start.tap()
        let welcomeShown = element(app, "signin.welcome").waitForExistence(timeout: 10)
        XCTAssertTrue(welcomeShown)
        let startEnabled = eventually { start.isEnabled }
        XCTAssertTrue(startEnabled, "signin.start enabled")
        let errorExists = app.staticTexts["signin.error"].exists
        XCTAssertFalse(errorExists)
        let zero = ["current_token=none", "exchange_requests=0", "authenticated_requests=0", "api_requests=0"]
        let noRequests = eventually { zero.allSatisfy { signInProof(app).contains($0) } }
        let proof = signInProof(app)
        XCTAssertTrue(noRequests, proof)
        logCheck(
            "A3",
            "\(isPhone ? "diveten-iPhone" : "diveten-iPad") cancel welcome=\(welcomeShown) start.enabled=\(startEnabled) signin.error=\(errorExists) \(proof)")
    }

    /// A refused exchange shows the retry message. The test transport records every request and the
    /// test asserts the counts: one exchange, no other API request and none with a token, and no
    /// signed-in state.
    @MainActor
    func testSignInRejectedExchangeShowsRetryMessage() throws {
        let app = launch(["-ui-testing-signin-rejected"], language: "en")
        let start = app.buttons["signin.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10), "signin.start")
        _ = assertEnglishSignInLaunch(app, start)
        start.tap()
        let error = app.staticTexts["signin.error"]
        XCTAssertTrue(error.waitForExistence(timeout: 10), "signin.error")
        XCTAssertEqual(error.label, "Sign-in did not finish. Try again.")
        let welcomeShown = element(app, "signin.welcome").exists
        XCTAssertTrue(welcomeShown)
        let expected = [
            "initial_token=none", "current_token=none", "apple_languages=(en)",
            "exchange_requests=1", "authenticated_requests=0", "api_requests=0",
        ]
        let refused = eventually { expected.allSatisfy { signInProof(app).contains($0) } }
        let proof = signInProof(app)
        XCTAssertTrue(refused, proof)
        guard refused else { return }
        logCheck(
            "A2",
            "\(isPhone ? "diveten-iPhone" : "diveten-iPad") failure=\"\(error.label)\" welcome=\(welcomeShown) \(proof) failed_exchange_api=not-sent")
    }

    /// Sign out in Réglages shows the welcome page.
    @MainActor
    func testSignOutShowsWelcomePage() throws {
        let app = launch()
        openSettings(app)
        let signOut = app.buttons["settings.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10))
        signOut.tap()
        confirmSignOut(app)
        XCTAssertTrue(element(app, "signin.welcome").waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["signin.start"].exists)
        logCheck("A5", "\(isPhone ? "diveten-iPhone" : "diveten-iPad") sign_out welcome=yes start=yes")
    }

    /// Sign out forgets the kept replies: offline afterwards, Compétitions has no copy to show.
    @MainActor
    func testSignOutForgetsSavedReplies() throws {
        let online = launch()
        XCTAssertTrue(row(online, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        openSettings(online)
        let signOut = online.buttons["settings.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10))
        signOut.tap()
        confirmSignOut(online)
        XCTAssertTrue(element(online, "signin.welcome").waitForExistence(timeout: 10))
        online.terminate()
        let app = launch(["-ui-testing-offline"])
        XCTAssertTrue(element(app, "load.error").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Pas de connexion Internet."].exists)
        XCTAssertFalse(element(app, "offline.banner").exists)
        XCTAssertFalse(row(app, "meets.row", "Omnium de Sainte-Ondine 2026").exists)
    }

    /// Signed out (every fixture request gets a 401), "Explorer avec des données d'exemple" opens the
    /// tabs on the sample replies bundled in the app, with the sample label, and Réglages (the gear) has the
    /// privacy and support links. "Quitter les données d'exemple" brings the welcome page back. The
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
        XCTAssertTrue(eventually { !element(app, "signin.welcome").exists }, "welcome page closed")
        logCheck("A5", "\(isPhone ? "diveten-iPhone" : "diveten-iPad") sample meets=yes label=Données d'exemple")
        shot(app, "fr", "sample-02-meets")

        openTab(app, "tab.calendar")
        XCTAssertTrue(row(app, "calendar.row", "Invitation de Noël de Sainte-Ondine").waitForExistence(timeout: 10))
        XCTAssertTrue(row(app, "sample.label", "Données d'exemple").waitForExistence(timeout: 10))

        openSettings(app)
        let leave = app.buttons["settings.leaveSample"]
        XCTAssertTrue(leave.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["settings.signOut"].exists)
        XCTAssertTrue(row(app, "sample.label", "Données d'exemple").waitForExistence(timeout: 10))
        shot(app, "fr", "sample-03-settings")

        // Réglages' sheet shows only part of the list (on iPad a centered sheet): swipe until both
        // links are in it.
        let support = element(app, "settings.support")
        let privacyPolicy = element(app, "settings.privacyPolicy")
        for _ in 0..<6 where !(support.exists && privacyPolicy.exists) { app.swipeUp() }
        XCTAssertTrue(support.exists)
        XCTAssertTrue(privacyPolicy.exists)
        shot(app, "fr", "sample-04-links")

        // Back to "Quitter" by closing and reopening Réglages, which opens at its top: a swipe down
        // at the top of a sheet would close it.
        closeSettings(app)
        openSettings(app)
        XCTAssertTrue(leave.waitForExistence(timeout: 10))
        leave.tap()
        XCTAssertTrue(app.buttons["signin.sample"].waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "signin.welcome").exists)
        logCheck("A5", "\(isPhone ? "diveten-iPhone" : "diveten-iPad") leave_sample welcome=yes")
    }

    /// The language picker in Réglages (the gear) renames the tabs: French at launch, English, then
    /// French.
    @MainActor
    func testLanguageRenamesTabs() throws {
        let app = launch()
        XCTAssertTrue(eventually { meetsLabel(app) == "Compétitions" }, "meets tab at launch")
        openSettings(app)
        let english = app.buttons["English"]
        XCTAssertTrue(english.waitForExistence(timeout: 10))
        english.tap()
        closeSettings(app)
        XCTAssertTrue(eventually(timeout: 20) { meetsLabel(app) == "Meets" }, "meets tab after English")
        openSettings(app)
        let french = app.buttons["Français"]
        XCTAssertTrue(french.waitForExistence(timeout: 10))
        french.tap()
        closeSettings(app)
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
    /// Athlètes shows no Suivis section but the sentence on how to follow a diver, and
    /// Réglages says no diver is followed.
    @MainActor
    func testFollowedWithNoVisibleResult() throws {
        let app = launch(follows: ["00000000-0000-4000-8000-0000000000ff"])
        openTab(app, "tab.athletes")
        XCTAssertTrue(element(app, "athletes.noFollowed").waitForExistence(timeout: 10))
        XCTAssertTrue(eventually { !text(app, "Suivis").exists }, "the Suivis heading is hidden")
        XCTAssertFalse(element(app, "athletes.followed").exists)
        openSettings(app)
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
        let folder = try fixtureCopy("diveten-standings")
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

    /// Sample mode: searching "le" in Rechercher lists each diver with their club, as the web's search does; a row
    /// still opens the diver.
    @MainActor
    func testSampleSearchShowsClubs() throws {
        let app = launchSample()
        searchFor(app, "le")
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
    /// Then Rechercher's Calendrier section keeps only the meet that matches.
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

        searchFor(app, "ondine")
        hideKeyboard(app)
        for _ in 0..<3 where !invitation.exists { element(app, "search.list").swipeUp() }
        XCTAssertTrue(invitation.exists, "Rechercher keeps the Invitation")
        XCTAssertFalse(row(app, "calendar.row", "Régionale de printemps").exists, "the undated meet is hidden")
        XCTAssertFalse(row(app, "calendar.row", "Coupe d'automne de Val-des-Hérons").exists)
    }

    /// A day of the month grid, by the start of its VoiceOver label ("5 décembre 2026, …").
    @MainActor
    private func day(_ app: XCUIApplication, _ date: String) -> XCUIElement {
        app.buttons
            .matching(NSPredicate(format: "identifier == 'calendar.day' AND label BEGINSWITH %@", date + ","))
            .firstMatch
    }

    /// Follow on the diver's page (from her club), then unfollow in Réglages, which lists only that
    /// diver; back on her page, the star is no longer selected and still reads Suivre and her name.
    @MainActor
    func testFollowThenUnfollow() throws {
        let app = launch()
        openTab(app, "tab.clubs")
        func openAlice() {
            let club = row(app, "clubs.row", "Club aquatique de Val-des-Hérons")
            XCTAssertTrue(club.waitForExistence(timeout: 10), "clubs.row")
            club.tap()
            let alice = row(app, "club.athlete", "COURVILLE, Alice")
            XCTAssertTrue(alice.waitForExistence(timeout: 10), "club.athlete")
            alice.tap()
        }
        openAlice()
        let follow = app.buttons["athlete.follow"]
        XCTAssertTrue(follow.waitForExistence(timeout: 10))
        XCTAssertEqual(follow.label, "Suivre COURVILLE, Alice")
        XCTAssertFalse(follow.isSelected, "not selected before the tap")
        follow.tap()
        XCTAssertTrue(eventually { follow.isSelected }, "selected after the tap")
        XCTAssertEqual(follow.label, "Suivre COURVILLE, Alice")
        back(app)
        back(app)
        openSettings(app)
        let unfollow = app.buttons["settings.unfollow"]
        XCTAssertTrue(unfollow.waitForExistence(timeout: 10))
        XCTAssertTrue(unfollow.label.contains("COURVILLE, Alice"), unfollow.label)
        XCTAssertEqual(app.buttons.matching(identifier: "settings.unfollow").count, 1)
        unfollow.tap()
        XCTAssertTrue(app.staticTexts["settings.noFollowed"].waitForExistence(timeout: 10))
        closeSettings(app)
        openAlice()
        XCTAssertTrue(follow.waitForExistence(timeout: 10))
        XCTAssertTrue(eventually { !follow.isSelected }, "not selected after unfollowing in Réglages")
        XCTAssertEqual(follow.label, "Suivre COURVILLE, Alice")
    }

    /// The star at the top right of a diver's page, in English then in French. Its VoiceOver name is
    /// Follow (Suivre) and the diver's name, the same in both states; a tap selects it and puts the
    /// diver in Athlètes' followed list; on her page opened from that list, a second tap clears it and
    /// takes her off the list. The page has one follow control, at the right above the By meet / By
    /// board switch, 44 pt or more each way. The English run saves the outlined and filled star in
    /// light mode and the filled star in dark mode. A teardown block sets light mode again, so a
    /// failure while dark never leaves the simulator dark.
    @MainActor
    func testFollowStar() throws {
        addTeardownBlock {
            XCUIDevice.shared.appearance = .light
            print("CHECK A3 teardown: appearance=\(XCUIDevice.shared.appearance == .light ? "light" : "dark")")
        }
        XCUIDevice.shared.appearance = .light
        for (language, word) in [("en", "Follow"), ("fr", "Suivre")] {
            let expected = "\(word) COURVILLE, Alice"
            let app = launch(language: language)
            openTab(app, "tab.clubs")
            let club = row(app, "clubs.row", "Club aquatique de Val-des-Hérons")
            XCTAssertTrue(club.waitForExistence(timeout: 10), "clubs.row")
            club.tap()
            let alice = row(app, "club.athlete", "COURVILLE, Alice")
            XCTAssertTrue(alice.waitForExistence(timeout: 10), "club.athlete")
            alice.tap()
            let star = app.buttons["athlete.follow"]
            XCTAssertTrue(star.waitForExistence(timeout: 10), "athlete.follow")
            let layout = element(app, "athlete.view")
            XCTAssertTrue(layout.waitForExistence(timeout: 10), "athlete.view")
            let window = app.windows.firstMatch.frame
            let controls = app.buttons.matching(identifier: "athlete.follow").count
            let first = app.navigationBars.buttons.element(boundBy: 0)
            logCheck(
                "A4",
                "\(language) star: label=\"\(star.label)\" size=\(Int(star.frame.width))x\(Int(star.frame.height)) "
                    + "midX=\(Int(star.frame.midX)) window=\(Int(window.width)) maxY=\(Int(star.frame.maxY)) "
                    + "switchMinY=\(Int(layout.frame.minY)) inBar=\(app.navigationBars.buttons["athlete.follow"].exists) "
                    + "controls=\(controls) firstBarButton=\"\(first.identifier)\" \"\(first.label)\"")
            logCheck("A1", "\(language) before the tap: label=\"\(star.label)\" selected=\(star.isSelected)")
            XCTAssertEqual(star.label, expected)
            XCTAssertFalse(star.isSelected, "not selected before the tap")
            XCTAssertEqual(controls, 1, "one follow control on the page")
            XCTAssertGreaterThanOrEqual(star.frame.width, 44, "touch target width")
            XCTAssertGreaterThanOrEqual(star.frame.height, 44, "touch target height")
            XCTAssertGreaterThan(star.frame.midX, window.midX, "at the right")
            XCTAssertLessThan(star.frame.maxY, layout.frame.minY, "above the By meet / By board switch")
            XCTAssertNotEqual(first.identifier, "athlete.follow", "the back button stays first in the bar")
            if language == "en" { shot(app, "en", "a1-not-followed-light") }

            star.tap()
            let selected = eventually { star.isSelected }
            logCheck("A1", "\(language) after the first tap: label=\"\(star.label)\" selected=\(star.isSelected)")
            XCTAssertTrue(selected, "selected after the first tap")
            XCTAssertEqual(star.label, expected, "the same name once followed")
            if language == "en" {
                shot(app, "en", "a1-followed-light")
                let lightSwitch = layout.screenshot().pngRepresentation
                let start = Date()
                XCUIDevice.shared.appearance = .dark
                let dark = eventually(timeout: 30) { layout.screenshot().pngRepresentation != lightSwitch }
                logCheck("A3", "en dark mode on screen=\(dark) after \(Int(Date().timeIntervalSince(start).rounded()))s")
                XCTAssertTrue(dark, "the page turns dark before the dark screenshot")
                Thread.sleep(forTimeInterval: 1)
                shot(app, "en", "a1-followed-dark")
                XCUIDevice.shared.appearance = .light
                let light = eventually(timeout: 30) { layout.screenshot().pngRepresentation == lightSwitch }
                logCheck("A3", "en light mode again=\(light)")
            }

            back(app)
            back(app)
            openTab(app, "tab.athletes")
            let followed = row(app, "athletes.followed", "COURVILLE, Alice")
            XCTAssertTrue(followed.waitForExistence(timeout: 10), "Alice in the followed list")
            logCheck("A2", "\(language) followed list: Alice=\(followed.exists) label=\"\(followed.label)\"")
            followed.tap()
            XCTAssertTrue(star.waitForExistence(timeout: 10), "athlete.follow from the followed list")
            let reopened = eventually { star.isSelected }
            logCheck("A1", "\(language) from the followed list: label=\"\(star.label)\" selected=\(star.isSelected)")
            XCTAssertTrue(reopened, "selected on the page opened from the followed list")
            XCTAssertEqual(star.label, expected)
            star.tap()
            let cleared = eventually { !star.isSelected }
            logCheck("A1", "\(language) after the second tap: label=\"\(star.label)\" selected=\(star.isSelected)")
            XCTAssertTrue(cleared, "not selected after the second tap")
            XCTAssertEqual(star.label, expected, "the same name once unfollowed")
            back(app)
            let empty = element(app, "athletes.noFollowed")
            XCTAssertTrue(empty.waitForExistence(timeout: 10), "athletes.noFollowed")
            logCheck("A2", "\(language) followed list after the second tap: Alice=\(followed.exists) noFollowed=\(empty.exists)")
            XCTAssertFalse(followed.exists, "Alice off the followed list")
        }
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

    /// Offline, Rechercher's name search reads the diver list the app saved when Rechercher opened
    /// online: the line with the list's date above the matches in the list's order; a search with no
    /// match shows the line and "Aucun résultat". The list stays for an English launch. The online launch
    /// waits until Rechercher has kept its three lists.
    @MainActor
    func testOfflineSearchFromSavedList() throws {
        let online = launch()
        searchFor(online, "le")
        XCTAssertTrue(row(online, "athletes.result", "COURVILLE, Alice").waitForExistence(timeout: 10))
        XCTAssertTrue(row(online, "athletes.result", "VERVILLE, Chloé").waitForExistence(timeout: 10))
        XCTAssertFalse(element(online, "athletes.offlineNote").exists, "the server's answer has no offline line")
        // "Aucun résultat" offline needs the three lists kept: "z" matches none of them, so it shows once
        // all three have loaded.
        searchFor(online, "z")
        XCTAssertTrue(online.staticTexts["search.noResults"].waitForExistence(timeout: 10), "the three lists are kept")
        online.terminate()

        let app = launch(["-ui-testing-offline"])
        searchFor(app, "le")
        let note = element(app, "athletes.offlineNote")
        XCTAssertTrue(note.waitForExistence(timeout: 10), "athletes.offlineNote")
        let frRows = try waitForResultRows(
            app, labels: ["COURVILLE, Alice · CAVH", "VERVILLE, Chloé · PLPM"])
        logCheck("A2", "fr le: line \"\(note.label)\"; rows top to bottom: \(frRows.map(\.label).joined(separator: " | "))")
        XCTAssertEqual(note.label, "Recherche hors ligne, liste du 15 novembre 2026")
        let firstRow = try XCTUnwrap(frRows.first?.frame.minY)
        XCTAssertLessThan(note.frame.minY, firstRow, "the line is above the rows")
        shot(app, "fr", "offline-search")

        searchFor(app, "chloé")
        let chloeRows = try waitForResultRows(app, labels: ["VERVILLE, Chloé · PLPM"])
        logCheck("A2", "fr chloé: rows \(chloeRows.map(\.label).joined(separator: " | "))")

        searchFor(app, "zz")
        let none = app.staticTexts["search.noResults"]
        XCTAssertTrue(none.waitForExistence(timeout: 10), "zz: search.noResults")
        let zzRows = try waitForResultRows(app, labels: [])
        let zzNote = element(app, "athletes.offlineNote")
        XCTAssertTrue(zzNote.exists, "zz: the line")
        logCheck("A2", "fr zz: line \"\(zzNote.label)\"; text \"\(none.label)\"; rows \(zzRows.count)")
        XCTAssertEqual(zzNote.label, "Recherche hors ligne, liste du 15 novembre 2026")
        XCTAssertEqual(none.label, "Aucun résultat")
        app.terminate()

        let english = launch(["-ui-testing-offline"], language: "en")
        searchFor(english, "le", label: "Search")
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
    /// Athlètes or Rechercher.
    @MainActor
    func testOfflineSearchWithoutList() throws {
        let online = launch()
        openTab(online, "tab.athletes")
        XCTAssertTrue(element(online, "athletes.noFollowed").waitForExistence(timeout: 10))
        openSettings(online)
        let signOut = online.buttons["settings.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10))
        signOut.tap()
        confirmSignOut(online)
        XCTAssertTrue(element(online, "signin.welcome").waitForExistence(timeout: 10))
        online.terminate()

        let app = launch(["-ui-testing-offline"])
        searchFor(app, "le")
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
        XCTAssertFalse(element(app, "search.noResults").exists, "no Aucun résultat")
        let listsError = element(app, "search.listsError")
        XCTAssertTrue(listsError.waitForExistence(timeout: 10), "search.listsError: the lists have no kept copy")
        XCTAssertEqual(listsError.label, "Pas de connexion Internet.")
        XCTAssertTrue(app.buttons["search.listsRetry"].exists, "search.listsRetry")
        shot(app, "fr", "offline-missing")
        app.terminate()

        let fresh = launch()
        XCTAssertTrue(row(fresh, "meets.row", "Omnium de Sainte-Ondine 2026").waitForExistence(timeout: 10))
        fresh.terminate()
        let english = launch(["-ui-testing-offline"], language: "en")
        searchFor(english, "le", label: "Search")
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
        for word in ["All", "Girls", "Mixed"] {
            XCTAssertTrue(app.buttons[word].exists, word)
        }
        XCTAssertFalse(app.buttons["Boys"].exists, "Boys: the meet has no boys' event")
        openTab(app, "tab.calendar")
        XCTAssertTrue(text(app, "Upcoming").waitForExistence(timeout: 10))
        XCTAssertTrue(text(app, "Past").exists)
        openSettings(app)
        XCTAssertTrue(text(app, "Followed divers").waitForExistence(timeout: 10))
        let noFollowed = app.staticTexts["settings.noFollowed"]
        XCTAssertTrue(noFollowed.exists)
        XCTAssertEqual(
            noFollowed.label, "You don't follow any divers yet. Find an athlete and tap Follow on their page.")
    }

    /// Rechercher sits apart at the right end of the tab bar, after the four tabs, labelled "Rechercher"
    /// ("Search" in English). iPhone: one tap opens it with the field at the bottom of the screen, the
    /// keyboard right under it and the cursor in it. iPad: Rechercher is a row of the sidebar, its
    /// page has the Réglages gear, and the row, else the magnifier at its top right, opens the field.
    @MainActor
    func testSearchTabOpensWithTheKeyboard() throws {
        let device = isPhone ? "diveten-iPhone" : "diveten-iPad"
        for (language, label) in [("en", "Search"), ("fr", "Rechercher")] {
            let app = launchSample(language: language)
            let button = searchButton(app, label: label)
            XCTAssertTrue(button.waitForExistence(timeout: 10), "\(language): \(label)")
            if isPhone {
                let labels = tabBarLabels(app)
                let clubs = app.tabBars.buttons.element(boundBy: 3)
                logCheck(
                    "A1",
                    "\(device) \(language) tabbar=\(labels) search=\"\(button.label)\" frame=\(button.frame) clubs.maxX=\(clubs.frame.maxX)")
                XCTAssertEqual(labels.count, 5, "\(labels)")
                XCTAssertEqual(labels.last, label)
                XCTAssertGreaterThan(button.frame.minX, clubs.frame.maxX, "the magnifier sits apart, right of Clubs")
            } else {
                logCheck("A6", "\(device) \(language) strip search=\"\(button.label)\" frame=\(button.frame)")
                XCTAssertEqual(button.label, label)
            }
            guard language == "fr" else {
                shot(app, language, "meets", screen: true)
                app.terminate()
                continue
            }
            shot(app, language, "search-before", screen: true)
            button.tap()
            let field = app.searchFields.firstMatch
            let keyboard = app.keyboards.firstMatch
            if isPhone {
                XCTAssertTrue(field.waitForExistence(timeout: 10), "search field after one tap")
                XCTAssertTrue(keyboard.waitForExistence(timeout: 10), "keyboard after one tap")
                let onboarding = app.buttons
                    .matching(NSPredicate(format: "label IN %@", ["Continue", "Continuer"])).firstMatch
                if onboarding.exists { onboarding.tap() }
                let focused = field.value(forKey: "hasKeyboardFocus") as? Bool ?? false
                let gap = keyboard.frame.minY - field.frame.maxY
                logCheck(
                    "A2",
                    "\(device) taps=1 field=\(field.frame) keyboard=\(keyboard.frame) gap=\(gap) focus=\(focused) screen=\(app.frame)")
                XCTAssertTrue(focused, "the cursor is in the field")
                XCTAssertGreaterThan(field.frame.midY, app.frame.height / 2, "the field is in the bottom half")
                XCTAssertGreaterThanOrEqual(gap, 0, "the field is above the keyboard")
                XCTAssertLessThanOrEqual(gap, 80, "the field is right above the keyboard")
                shot(app, language, "search-open", screen: true)
            } else {
                let gear = app.buttons["settings.open"].firstMatch
                XCTAssertTrue(gear.waitForExistence(timeout: 10), "Rechercher's gear")
                logCheck("A5", "\(device) Rechercher gear=yes label=\(gear.label)")
                // The sidebar's row can open the field itself; else the magnifier at the top right does.
                let direct = field.waitForExistence(timeout: 3)
                if !direct {
                    let corner = cornerMagnifier(app, label: label)
                    XCTAssertTrue(corner.waitForExistence(timeout: 10), "the magnifier at the top right")
                    corner.tap()
                }
                XCTAssertTrue(field.waitForExistence(timeout: 10), "iPad search field")
                XCTAssertTrue(keyboard.waitForExistence(timeout: 10), "iPad keyboard")
                let focused = field.value(forKey: "hasKeyboardFocus") as? Bool ?? false
                logCheck("A6", "\(device) field=\(field.frame) keyboard=\(keyboard.frame) focus=\(focused) direct=\(direct)")
                XCTAssertTrue(focused, "the cursor is in the field")
            }
            app.terminate()
        }
    }

    /// Sample data, "le": Athlètes (Alice, then Chloé), Compétitions (the Val-des-Hérons invitation, by
    /// its pool), then Calendrier (the spring regional), top to bottom. No club matches, so no Clubs
    /// section; no section has more than 5, so no "Tout voir". A name opens the diver, a meet the meet.
    /// On iPad the screenshot puts the sidebar with Rechercher beside the results.
    @MainActor
    func testSearchGroupsResults() throws {
        let device = isPhone ? "diveten-iPhone" : "diveten-iPad"
        let app = launchSample()
        var strip: XCUIScreenshot?
        if !isPhone {
            let button = searchButton(app)
            XCTAssertTrue(button.waitForExistence(timeout: 10), "tab.search")
            button.tap()
            XCTAssertTrue(app.buttons["settings.open"].firstMatch.waitForExistence(timeout: 10))
            strip = XCUIScreen.main.screenshot()
        }
        searchFor(app, "le")
        XCTAssertTrue(row(app, "athletes.result", "COURVILLE, Alice").waitForExistence(timeout: 10), "alice")
        hideKeyboard(app)
        let expected = ["athletes.result", "athletes.result", "search.meet", "calendar.row"]
        var rows: [(id: String, label: String)] = []
        let grouped = eventually {
            rows = (try? searchRows(app)) ?? []
            return rows.map { $0.id } == expected
        }
        logCheck("A3", "\(device) le rows top to bottom: \(rows.map { "\($0.id)=\($0.label)" }.joined(separator: " | "))")
        XCTAssertTrue(grouped, "rows: \(rows.map { $0.id })")
        guard grouped else { return }
        XCTAssertEqual(rows[0].label, "COURVILLE, Alice · CAVH")
        XCTAssertEqual(rows[1].label, "VERVILLE, Chloé · PLPM")
        XCTAssertTrue(rows[2].label.hasPrefix(Self.valDesHerons), rows[2].label)
        XCTAssertTrue(rows[3].label.hasPrefix("Régionale de printemps"), rows[3].label)
        let seeAll = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'search.seeAll.'")).count
        let clubs = app.buttons.matching(identifier: "search.club").count
        let noResults = element(app, "search.noResults").exists
        logCheck("A3", "\(device) le: clubs=\(clubs) seeAll=\(seeAll) noResults=\(noResults)")
        XCTAssertEqual(clubs, 0)
        XCTAssertEqual(seeAll, 0)
        XCTAssertFalse(noResults)
        if let strip {
            composite([("Rechercher", strip), ("« le »", XCUIScreen.main.screenshot())], "fr", "search-le")
        } else {
            shot(app, "fr", "search-le", screen: true)
        }

        row(app, "athletes.result", "COURVILLE, Alice").tap()
        let follow = app.buttons["athlete.follow"]
        XCTAssertTrue(follow.waitForExistence(timeout: 10), "athlete.follow")
        let header = text(app, "COURVILLE, Alice")
        logCheck("A3", "\(device) Alice opens: header=\(header.exists) follow=\(follow.label)")
        XCTAssertTrue(header.exists, "Alice's header")
        back(app)
        let meet = row(app, "search.meet", Self.valDesHerons)
        XCTAssertTrue(meet.waitForExistence(timeout: 10), "search.meet")
        for _ in 0..<3 where !meet.isHittable { element(app, "search.list").swipeUp() }
        meet.tap()
        let meetHeader = element(app, "meet.header")
        XCTAssertTrue(meetHeader.waitForExistence(timeout: 10), "meet.header")
        logCheck("A3", "\(device) the invitation opens: meet.header=\(meetHeader.label)")
        XCTAssertTrue(meetHeader.label.hasPrefix(Self.valDesHerons), meetHeader.label)
    }

    /// A copy of the fixtures whose name search answers seven made-up names: Athlètes shows the first
    /// 5, then "Tout voir (7)", which opens all seven in the answer's order. The sample data has no
    /// list with more than 5 matches and must equal the fixtures, so this test changes a copy.
    @MainActor
    func testSearchSeeAll() throws {
        let device = isPhone ? "diveten-iPhone" : "diveten-iPad"
        let folder = try fixtureCopy("diveten-seeall")
        let names = [
            "BELLEFLEUR, Aube", "DELAGRÈVE, Brise", "FLEURIMONT, Cime", "LÉVEILLÉ, Dune",
            "MERLEAU, Écume", "PELLERIN, Flore", "VALLÉE, Grève",
        ]
        let athletes = names.enumerated().map { index, name in
            ["id": "00000000-0000-4000-8000-0000000001a\(index + 1)", "name": name, "club": "CAVH"]
        }
        let reply: [String: Any] = ["athletes": athletes, "hasMore": false]
        try JSONSerialization.data(withJSONObject: reply).write(to: folder.appending(path: "athletes-search.json"))
        let labels = names.map { "\($0) · CAVH" }

        let app = launch(fixtures: folder.path(percentEncoded: false))
        searchFor(app, "le")
        XCTAssertTrue(row(app, "athletes.result", names[0]).waitForExistence(timeout: 10), names[0])
        hideKeyboard(app)
        let seeAll = app.buttons["search.seeAll.athletes"]
        XCTAssertTrue(seeAll.waitForExistence(timeout: 10), "search.seeAll.athletes")
        let shown = try waitForResultRows(app, labels: Array(labels.prefix(5)))
        logCheck(
            "A3",
            "\(device) le: \(shown.count) names then \"\(seeAll.label)\"; rows \(shown.map(\.label).joined(separator: " | "))")
        XCTAssertEqual(seeAll.label, "Tout voir (7)")
        let section = XCUIScreen.main.screenshot()
        seeAll.tap()
        XCTAssertTrue(element(app, "search.all").waitForExistence(timeout: 10), "search.all")
        let all = try waitForResultRows(app, labels: labels)
        logCheck("A3", "\(device) Tout voir: \(all.count) rows \(all.map(\.label).joined(separator: " | "))")
        composite([("Rechercher « le »", section), ("Tout voir (7)", XCUIScreen.main.screenshot())], "fr", "search-seeall")
    }

    /// Sample data: Compétitions, Calendrier, Athlètes and Clubs show no search box; the level chips, the
    /// list/month switch and the sort menus still work, and each tab has the Réglages gear at the top
    /// right. Réglages left the tab bar, so four tabs plus Rechercher fit with no "Autre".
    @MainActor
    func testTabsHaveNoSearchBox() throws {
        let device = isPhone ? "diveten-iPhone" : "diveten-iPad"
        let app = launchSample()
        if isPhone {
            logCheck("A5", "\(device) tabbar=\(tabBarLabels(app))")
            XCTAssertEqual(tabBarLabels(app), Self.frenchLabels + ["Rechercher"])
        } else {
            let shown = UITestData.tabs.map { app.buttons[$0].firstMatch.exists }
            let settingsTab = app.buttons["tab.settings"].exists
            logCheck("A5", "\(device) strip=\(UITestData.tabs) shown=\(shown) tab.settings=\(settingsTab)")
            XCTAssertFalse(settingsTab)
        }
        let tabs: [(id: String, name: String, control: String)] = [
            ("tab.meets", "Compétitions", "meets.sort"),
            ("tab.calendar", "Calendrier", "calendar.sort"),
            ("tab.athletes", "Athlètes", "athletes.noFollowed"),
            ("tab.clubs", "Clubs", "clubs.sort"),
        ]
        var shots: [(caption: String, screenshot: XCUIScreenshot)] = []
        for item in tabs {
            openTab(app, item.id)
            XCTAssertTrue(element(app, item.control).waitForExistence(timeout: 10), "\(item.name): \(item.control)")
            let gear = app.buttons["settings.open"].firstMatch
            XCTAssertTrue(gear.waitForExistence(timeout: 10), "\(item.name): settings.open")
            let searchFields = app.searchFields.count
            let textFields = app.textFields.count
            logCheck("A4", "\(device) \(item.name) searchFields=\(searchFields) textFields=\(textFields) \(item.control)=yes")
            logCheck("A5", "\(device) \(item.name) gear=yes label=\(gear.label)")
            XCTAssertEqual(searchFields, 0, item.name)
            XCTAssertEqual(textFields, 0, item.name)
            shots.append((caption: item.name, screenshot: XCUIScreen.main.screenshot()))
        }
        composite(shots, "fr", "tabs")

        openTab(app, "tab.meets")
        app.buttons["meets.level.regional"].tap()
        XCTAssertTrue(eventually { !self.row(app, "meets.row", Self.omnium).exists }, "Régional hides the Omnium")
        XCTAssertTrue(row(app, "meets.row", Self.championnat).exists, "Régional keeps the Championnat")
        app.buttons["meets.level.all"].tap()
        XCTAssertTrue(row(app, "meets.row", Self.omnium).waitForExistence(timeout: 10), "Toutes")
        logCheck("A4", "\(device) Compétitions: Régional hides the Omnium and keeps the Championnat; Toutes brings it back")

        openTab(app, "tab.calendar")
        app.buttons["Mois"].tap()
        XCTAssertTrue(app.buttons["calendar.prevMonth"].waitForExistence(timeout: 10), "month grid")
        app.buttons["Liste"].tap()
        XCTAssertTrue(element(app, "calendar.row").waitForExistence(timeout: 10), "list")
        logCheck("A4", "\(device) Calendrier: Mois shows the grid, Liste the list")

        openTab(app, "tab.clubs")
        app.buttons["clubs.sort"].tap()
        let byName = app.buttons["Nom"]
        XCTAssertTrue(byName.waitForExistence(timeout: 10), "the sort menu offers Nom")
        byName.tap()
        XCTAssertTrue(row(app, "clubs.row", "Club aquatique de Val-des-Hérons").waitForExistence(timeout: 10))
        logCheck(
            "A4",
            "\(device) Clubs: sort menu Nom picked, \(app.buttons.matching(identifier: "clubs.row").count) rows")
    }
}
