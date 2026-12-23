import UIKit
import XCTest

/// Athlètes' empty state, pull to refresh, the reload on return to the app, the sign-out dialog and
/// Rechercher's list states, on fixture data (Helpers.swift). Every test starts the app in French
/// unless it says otherwise and logs `CHECK A<n>` lines for the proof.
final class FollowRefreshTests: XCTestCase {
    private static let noFollowedFr =
        "Aucun plongeur suivi pour l'instant. Cherchez un athlète et touchez Suivre sur sa fiche."
    private static let signOutConfirmFr =
        "Les résultats gardés hors ligne et la liste des plongeurs seront effacés de cet appareil. Vos plongeurs et clubs suivis restent."
    private static let signOutConfirmEn =
        "Results kept for offline use and the diver list will be removed from this device. Your followed divers and clubs stay."
    private static let omnium = "Omnium de Sainte-Ondine 2026"

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private var device: String { isPhone ? "iPhone" : "iPad" }

    /// A1. No followed diver: the sentence and Rechercher fill Athlètes, and Rechercher opens the search
    /// field with the keyboard. Following Alice, Athlètes lists her under Suivis instead.
    @MainActor
    func testAthletesEmptyOpensSearch() throws {
        let app = launch()
        openTab(app, "tab.athletes")
        let sentence = element(app, "athletes.noFollowed")
        XCTAssertTrue(sentence.waitForExistence(timeout: 10), "athletes.noFollowed")
        let open = app.buttons["athletes.openSearch"]
        XCTAssertTrue(open.waitForExistence(timeout: 10), "athletes.openSearch")
        logCheck("A1", "\(device) empty: sentence=\"\(sentence.label)\" button=\"\(open.label)\"")
        XCTAssertEqual(sentence.label, Self.noFollowedFr)
        XCTAssertEqual(open.label, "Rechercher")
        let before = XCUIScreen.main.screenshot()
        open.tap()
        let field = app.searchFields.firstMatch
        let fieldShown = field.waitForExistence(timeout: 10)
        let focused = fieldShown && eventually { (field.value(forKey: "hasKeyboardFocus") as? Bool) == true }
        let keyboard = app.keyboards.firstMatch.waitForExistence(timeout: 5)
        let onSearch = element(app, "search.list").exists
        logCheck("A1", "\(device) after the tap: search.list=\(onSearch) field=\(fieldShown) focus=\(focused) keyboard=\(keyboard)")
        composite([("Athlètes", before), ("Rechercher", XCUIScreen.main.screenshot())], "fr", "a1-athletes-empty")
        XCTAssertTrue(onSearch, "Rechercher shows")
        XCTAssertTrue(focused, "the cursor is in the search field")
        app.terminate()

        let following = launch(follows: [UITestData.alice])
        openTab(following, "tab.athletes")
        let alice = row(following, "athletes.followed", "COURVILLE, Alice")
        XCTAssertTrue(alice.waitForExistence(timeout: 10), "Alice under Suivis")
        let heading = text(following, "Suivis").exists
        let button = following.buttons["athletes.openSearch"].exists
        logCheck("A1", "\(device) following Alice: row=yes Suivis=\(heading) openSearch=\(button)")
        XCTAssertTrue(heading, "the Suivis heading")
        XCTAssertFalse(button, "no Rechercher button")
    }

    /// A2. One pull down on Compétitions sends one more load and keeps the Omnium; offline, the kept
    /// meets and the offline line stay too. Following Alice, a pull on Athlètes keeps her row.
    @MainActor
    func testPullRefreshKeepsRows() throws {
        let online = launch()
        let meet = row(online, "meets.row", Self.omnium)
        XCTAssertTrue(meet.waitForExistence(timeout: 10), "meets.row")
        XCTAssertTrue(eventually { loads(online) == "1" }, "first load: \(loads(online))")
        pullDown(element(online, "meets.list"))
        XCTAssertTrue(eventually { loads(online) == "2" }, "after the pull: \(loads(online))")
        let onlineOnce = !eventually(timeout: 2) { loads(online) != "2" }
        logCheck("A2", "\(device) online pull: loads 1 -> \(loads(online)) row=\(meet.exists)")
        XCTAssertTrue(onlineOnce, "one pull, one load")
        XCTAssertTrue(meet.exists, "the Omnium stays")
        online.terminate()

        let offline = launch(["-ui-testing-offline"])
        let kept = row(offline, "meets.row", Self.omnium)
        XCTAssertTrue(kept.waitForExistence(timeout: 10), "kept meets.row")
        let banner = element(offline, "offline.banner")
        XCTAssertTrue(banner.waitForExistence(timeout: 10), "offline.banner")
        XCTAssertTrue(eventually { loads(offline) == "1" }, "offline first load: \(loads(offline))")
        pullDown(element(offline, "meets.list"))
        XCTAssertTrue(eventually { loads(offline) == "2" }, "offline after the pull: \(loads(offline))")
        let offlineOnce = !eventually(timeout: 2) { loads(offline) != "2" }
        logCheck("A2", "\(device) offline pull: loads 1 -> \(loads(offline)) row=\(kept.exists) line=\"\(banner.label)\"")
        XCTAssertTrue(offlineOnce, "one pull, one load offline")
        XCTAssertTrue(kept.exists, "the kept Omnium stays")
        XCTAssertTrue(banner.label.hasPrefix("Affiché hors ligne, mis à jour le"), banner.label)
        offline.terminate()

        let following = launch(follows: [UITestData.alice])
        openTab(following, "tab.athletes")
        let alice = row(following, "athletes.followed", "COURVILLE, Alice")
        XCTAssertTrue(alice.waitForExistence(timeout: 10), "Alice under Suivis")
        pullDown(element(following, "athletes.list"))
        let stays = !eventually(timeout: 3) { !alice.exists }
        logCheck("A2", "\(device) Athlètes pull: Alice row=\(stays ? "stays" : "gone")")
        XCTAssertTrue(stays, "Alice's row stays")
    }

    /// A3. A launch loads Compétitions once; back from the Home Screen it loads once more and keeps
    /// its rows.
    @MainActor
    func testReturnReloadsOnce() throws {
        let app = launch()
        let meet = row(app, "meets.row", Self.omnium)
        XCTAssertTrue(meet.waitForExistence(timeout: 10), "meets.row")
        XCTAssertTrue(eventually { loads(app) == "1" }, "launch: \(loads(app))")
        let launchOnce = !eventually(timeout: 2) { loads(app) != "1" }
        logCheck("A3", "\(device) fresh launch: loads=\(loads(app))")
        XCTAssertTrue(launchOnce, "a launch loads once")
        XCUIDevice.shared.press(.home)
        // `wait(for:)` runs the run loop, which `app.state` needs to see the change; a sleep does not.
        let left = app.wait(for: .runningBackground, timeout: 10) || app.wait(for: .runningBackgroundSuspended, timeout: 2)
        XCTAssertTrue(left, "in the background: state \(app.state.rawValue)")
        // Lets the app's scene report the background before it comes back.
        Thread.sleep(forTimeInterval: 1)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "back in the foreground")
        XCTAssertTrue(eventually { loads(app) == "2" }, "after the return: \(loads(app))")
        let returnOnce = !eventually(timeout: 2) { loads(app) != "2" }
        logCheck("A3", "\(device) after the Home Screen: loads=\(loads(app)) row=\(meet.exists)")
        XCTAssertTrue(returnOnce, "one return, one load")
        XCTAssertTrue(meet.exists, "the Omnium stays")
    }

    /// A4. Sign out opens a dialog with Se déconnecter and Annuler. Annuler keeps Réglages and the tabs;
    /// Se déconnecter shows the welcome page. English too.
    @MainActor
    func testSignOutAsksFirst() throws {
        let app = launch()
        openSettings(app)
        let signOut = app.buttons["settings.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10), "settings.signOut")
        signOut.tap()
        let message = labelled(app, Self.signOutConfirmFr)
        XCTAssertTrue(message.waitForExistence(timeout: 10), "the dialog's sentence")
        let confirm = signOutConfirmButton(app)
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "the dialog's Se déconnecter")
        let cancel = signOutCancelButton(app)
        XCTAssertTrue(cancel.waitForExistence(timeout: 10), "the dialog's Annuler")
        let cancels = visibleButtonCount(app, label: "Annuler")
        let frShot = XCUIScreen.main.screenshot()
        logCheck("A4", "\(device) fr dialog: sentence=\"\(message.label)\" confirm=\"\(confirm.label)\" cancel=\"\(cancel.label)\" annuler buttons=\(cancels)")
        XCTAssertEqual(confirm.label, "Se déconnecter")
        XCTAssertEqual(cancel.label, "Annuler")
        XCTAssertEqual(cancels, 1, "one Annuler")
        cancel.tap()
        XCTAssertTrue(eventually { !message.exists }, "the dialog closed")
        let welcome = element(app, "signin.welcome")
        logCheck("A4", "\(device) after Annuler: settings.signOut=\(signOut.exists) welcome=\(welcome.exists)")
        XCTAssertTrue(signOut.exists, "Réglages still shows Sign out")
        XCTAssertFalse(welcome.exists, "no welcome page")
        closeSettings(app)
        let tabs = tab(app, "tab.meets").waitForExistence(timeout: 10)
        logCheck("A4", "\(device) Réglages closed: tabs=\(tabs)")
        XCTAssertTrue(tabs, "the tabs show")
        openSettings(app)
        XCTAssertTrue(signOut.waitForExistence(timeout: 10), "settings.signOut again")
        signOut.tap()
        confirmSignOut(app)
        XCTAssertTrue(welcome.waitForExistence(timeout: 10), "signin.welcome")
        let start = app.buttons["signin.start"].exists
        logCheck("A4", "\(device) after Se déconnecter: welcome=yes start=\(start)")
        XCTAssertTrue(start, "signin.start")
        app.terminate()

        let english = launch(language: "en")
        openSettings(english)
        let enSignOut = english.buttons["settings.signOut"]
        XCTAssertTrue(enSignOut.waitForExistence(timeout: 10), "settings.signOut in English")
        enSignOut.tap()
        let enMessage = labelled(english, Self.signOutConfirmEn)
        XCTAssertTrue(enMessage.waitForExistence(timeout: 10), "the dialog's sentence in English")
        let enConfirm = signOutConfirmButton(english)
        XCTAssertTrue(enConfirm.waitForExistence(timeout: 10), "the dialog's Sign out")
        let enCancel = signOutCancelButton(english)
        XCTAssertTrue(enCancel.waitForExistence(timeout: 10), "the dialog's Cancel")
        let enCancels = visibleButtonCount(english, label: "Cancel")
        let enShot = XCUIScreen.main.screenshot()
        logCheck("A4", "\(device) en dialog: sentence=\"\(enMessage.label)\" confirm=\"\(enConfirm.label)\" cancel=\"\(enCancel.label)\" cancel buttons=\(enCancels)")
        composite([("Français", frShot), ("English", enShot)], "fr", "a4-sign-out-dialog")
        XCTAssertEqual(enConfirm.label, "Sign out")
        XCTAssertEqual(enCancel.label, "Cancel")
        XCTAssertEqual(enCancels, 1, "one Cancel")
        enCancel.tap()
        XCTAssertTrue(eventually { !enMessage.exists }, "the English dialog closed")
    }

    /// A5. Offline with no kept list (after Sign out), Rechercher never says "Aucun résultat": it shows
    /// the lists' error with Réessayer, again after Réessayer, and for a one-letter search.
    @MainActor
    func testSearchWaitsForLists() throws {
        let online = launch()
        openSettings(online)
        let signOut = online.buttons["settings.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10), "settings.signOut")
        signOut.tap()
        confirmSignOut(online)
        XCTAssertTrue(element(online, "signin.welcome").waitForExistence(timeout: 10), "signed out")
        online.terminate()

        let app = launch(["-ui-testing-offline"])
        searchFor(app, "Omnium")
        let none = element(app, "search.noResults")
        // Every quarter second for 10 s: 40 checks, the n-th due at n × 0.25 s from the start.
        let start = Date()
        var checks = 0
        var seen = 0
        for tick in 0..<40 {
            let wait = start.addingTimeInterval(Double(tick) * 0.25).timeIntervalSinceNow
            if wait > 0 { Thread.sleep(forTimeInterval: wait) }
            checks += 1
            if none.exists { seen += 1 }
        }
        let span = Date().timeIntervalSince(start)
        let listsError = element(app, "search.listsError")
        let retry = app.buttons["search.listsRetry"]
        XCTAssertTrue(listsError.waitForExistence(timeout: 10), "search.listsError")
        let athletesRetry = app.buttons["load.retry"].exists
        logCheck("A5", "\(device) fr Omnium offline without lists: noResults seen \(seen) of \(checks) checks, one due every 0.25 s from 0 to 9.75 s (done after \(String(format: "%.1f", span)) s); error=\"\(listsError.label)\" retry=\"\(retry.label)\" athletes load.retry=\(athletesRetry)")
        XCTAssertEqual(seen, 0, "no Aucun résultat")
        XCTAssertEqual(listsError.label, "Pas de connexion Internet.")
        XCTAssertTrue(retry.exists, "search.listsRetry")
        XCTAssertEqual(retry.label, "Réessayer")
        XCTAssertFalse(athletesRetry, "the athletes section has no Réessayer")
        hideKeyboard(app)
        shot(app, "fr", "a5-search-error", screen: true)

        retry.tap()
        let again = eventually { listsError.exists && listsError.label == "Pas de connexion Internet." && retry.exists }
        logCheck("A5", "\(device) after Réessayer: error=\"\(listsError.label)\" noResults=\(none.exists)")
        XCTAssertTrue(again, "the error row again")
        XCTAssertFalse(none.exists, "no Aucun résultat after Réessayer")

        searchFor(app, "z")
        let shownForZ = eventually(timeout: 3) { none.exists }
        logCheck("A5", "\(device) fr z offline without lists: noResults=\(shownForZ) error=\(listsError.exists)")
        XCTAssertFalse(shownForZ, "no Aucun résultat for one letter")
        XCTAssertTrue(listsError.exists, "the error row for one letter")
    }
}

extension XCTestCase {
    /// The load count of the screen's `RemoteContent` (a Debug `-ui-testing` element); "" when missing.
    @MainActor
    func loads(_ app: XCUIApplication) -> String {
        let count = app.staticTexts["remote.loads"].firstMatch
        return count.exists ? count.label : ""
    }

    /// Pulls a list down from its upper part and holds, as a person refreshes it.
    @MainActor
    func pullDown(_ list: XCUIElement) {
        XCTAssertTrue(list.waitForExistence(timeout: 10), "\(list)")
        let start = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
        let end = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
        start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.5)
    }

    /// The first element of any kind whose label is exactly `text`, such as a dialog's sentence.
    @MainActor
    func labelled(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch
    }

    /// The sign-out dialog's Se déconnecter (Sign out): by its identifier, or by its label when iOS
    /// leaves dialog buttons without one; never Réglages' own Sign out button.
    @MainActor
    func signOutConfirmButton(_ app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(
            NSPredicate(
                format: "identifier == 'settings.signOutConfirm' OR (label IN %@ AND identifier != 'settings.signOut')",
                ["Se déconnecter", "Sign out"])
        ).firstMatch
    }

    /// How many buttons labelled `label` show: XCUITest lists each button of a dialog popover twice at the
    /// same frame, so this counts distinct hittable frames, rounded to whole points.
    @MainActor
    func visibleButtonCount(_ app: XCUIApplication, label: String) -> Int {
        let buttons = app.buttons.matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex
        let frames = buttons.filter(\.isHittable).map { button in
            let f = button.frame
            return [f.minX, f.minY, f.width, f.height].map { Int($0.rounded()) }
        }
        return Set(frames).count
    }

    /// The sign-out dialog's Annuler (Cancel), by its identifier or its label.
    @MainActor
    func signOutCancelButton(_ app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(
            NSPredicate(format: "identifier == 'settings.signOutCancel' OR label IN %@", ["Annuler", "Cancel"])
        ).firstMatch
    }

    /// Taps the dialog's Se déconnecter once Réglages' Sign out has opened it.
    @MainActor
    func confirmSignOut(_ app: XCUIApplication) {
        let confirm = signOutConfirmButton(app)
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "the sign-out dialog's Se déconnecter")
        confirm.tap()
    }
}
