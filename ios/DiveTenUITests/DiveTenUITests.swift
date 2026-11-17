import UIKit
import XCTest

/// The app on fixture data (Helpers.swift). Every test starts the app in French unless it says
/// otherwise.
final class DiveTenUITests: XCTestCase {
    private static let frenchLabels = ["Compétitions", "Calendrier", "Athlètes", "Clubs", "Réglages"]

    override func setUpWithError() throws {
        continueAfterFailure = false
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
