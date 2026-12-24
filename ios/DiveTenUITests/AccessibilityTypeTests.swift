import XCTest

/// Large text and VoiceOver on fixture data (Helpers.swift): the rows at AX3, the followed diver's
/// row, the month grid and a diver page's bar at AX5, the rank and calendar-link labels, the HC and
/// V legend of a ranking and of a diver's page, and the sex filter. Every test starts the app in
/// French unless it says otherwise. Each CHECK line names the brief's acceptance item.
final class AccessibilityTypeTests: XCTestCase {
    private static let omnium = "Omnium de Sainte-Ondine 2026"
    private static let girls1m = "Filles 13-14 1\u{00A0}m Finale"
    private static let girls1mEn = "Girls 13-14 1\u{00A0}m Final"
    /// The text size as a launch argument: AX3, and AX5, the largest.
    private static let ax3 = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"]
    private static let ax5 = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
    /// Every segment the sex filter can show, in French and in English.
    private static let sexesFr = ["Toutes", "Filles", "Garçons", "Mixte"]
    private static let sexesEn = ["All", "Girls", "Boys", "Mixed"]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private var device: String {
        isPhone ? "iphone" : "ipad"
    }

    /// A fixture copy whose meet has its second event, the mixed synchro, set to `sex`; its path.
    @MainActor
    private func meetCopy(secondEventSex sex: String) throws -> String {
        let folder = try fixtureCopy("diveten-a11y-meet")
        let file = folder.appending(path: "meet.json")
        var meet = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        var events = try XCTUnwrap(meet["events"] as? [[String: Any]])
        XCTAssertEqual(events.count, 2)
        XCTAssertEqual(events[1]["sex"] as? String, "X")
        events[1]["sex"] = sex
        meet["events"] = events
        try JSONSerialization.data(withJSONObject: meet).write(to: file)
        return folder.path(percentEncoded: false)
    }

    /// A fixture copy whose entry reply gives Alice's first dive, 103B, a 2-point penalty; its path.
    @MainActor
    private func penaltyCopy() throws -> String {
        let folder = try fixtureCopy("diveten-a11y-penalty")
        let file = folder.appending(path: "entry.json")
        var entry = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        var dives = try XCTUnwrap(entry["dives"] as? [[String: Any]])
        XCTAssertEqual(dives.first?["code"] as? String, "103B")
        dives[0]["penalty"] = 2
        entry["dives"] = dives
        try JSONSerialization.data(withJSONObject: entry).write(to: file)
        logCheck("A1", "\(device) fixture copy \(folder.lastPathComponent)/entry.json dives[0] code=103B penalty=2")
        return folder.path(percentEncoded: false)
    }

    /// From the meets list: the Omnium's page.
    @MainActor
    private func openOmnium(_ app: XCUIApplication) {
        let meet = row(app, "meets.row", Self.omnium)
        reveal(app, meet)
        meet.tap()
        // At AX3 the events start below the fold, where the list has not built them yet.
        XCTAssertTrue(element(app, "meet.list").waitForExistence(timeout: 10), "meet.list")
    }

    /// From the meets list: the Omnium, then its event `event`.
    @MainActor
    private func openOmniumEvent(_ app: XCUIApplication, _ event: String) {
        openOmnium(app)
        let eventRow = row(app, "meet.event", event)
        reveal(app, eventRow)
        eventRow.tap()
        XCTAssertTrue(element(app, "event.list").waitForExistence(timeout: 10), "event.list")
    }

    /// The sex filter's segments that show, left to right, out of `labels`.
    @MainActor
    private func segments(_ app: XCUIApplication, _ labels: [String]) -> [String] {
        labels.map { app.buttons[$0] }
            .filter(\.exists)
            .sorted { $0.frame.minX < $1.frame.minX }
            .map(\.label)
    }

    /// A1. At AX3 each row leads with the name or event label, with the rank and total under it: the
    /// event, Alice's dives, and her page by meet and by board. A fixture copy gives her first dive a
    /// penalty, so the dives screen also shows the penalty line above points, cumul and rank.
    @MainActor
    func testRowsStackAtAX3() throws {
        let fixtures = try penaltyCopy()
        let app = launch(Self.ax3, fixtures: fixtures)
        openOmniumEvent(app, Self.girls1m)
        let alice = row(app, "event.row", "COURVILLE, Alice")
        reveal(app, alice)
        logCheck("A1", "\(device) AX3 event.row=\"\(alice.label)\" frame=\(alice.frame)")
        XCTAssertTrue(alice.label.hasPrefix("COURVILLE, Alice"), alice.label)
        XCTAssertTrue(alice.label.contains("Rang 1"), alice.label)
        shot(app, "fr", "A1-event-ax3")

        alice.tap()
        let dive = row(app, "entry.dive", "103B")
        reveal(app, dive)
        logCheck("A1", "\(device) AX3 entry.dive=\"\(dive.label)\" frame=\(dive.frame)")
        XCTAssertTrue(dive.label.contains("Pén. -2, Points 32.00, Cumul 32.00, Rang 2"), dive.label)
        // At AX3 the row takes most of the screen, so a swipe runs past it: drag its top to 15% down.
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        let up = start.withOffset(CGVector(dx: 0, dy: app.frame.height * 0.15 - dive.frame.minY))
        start.press(forDuration: 0.05, thenDragTo: up, withVelocity: .slow, thenHoldForDuration: 0.3)
        logCheck("A1", "\(device) AX3 entry.dive scrolled for the shot minY=\(dive.frame.minY) maxY=\(dive.frame.maxY) screen=\(app.frame.height)")
        XCTAssertLessThanOrEqual(dive.frame.maxY, app.frame.height * 0.85, "entry.dive is not whole on screen")
        shot(app, "fr", "A1-entry-ax3")

        let diver = row(app, "entry.diver", "COURVILLE, Alice")
        reveal(app, diver)
        diver.tap()
        let result = element(app, "athlete.result")
        reveal(app, result)
        logCheck("A1", "\(device) AX3 athlete.result=\"\(result.label)\" frame=\(result.frame)")
        shot(app, "fr", "A1-athlete-meet-ax3")

        let bests = element(app, "athlete.personalBests")
        reveal(app, bests)
        bests.tap()
        let best = element(app, "bests.total")
        reveal(app, best)
        logCheck("A1", "\(device) AX3 bests.total=\"\(best.label)\" frame=\(best.frame)")
        shot(app, "fr", "A1-athlete-bests-ax3")
        back(app)
        let byBoard = app.buttons["Par tremplin"]
        reveal(app, byBoard)
        byBoard.tap()
        let boardResult = element(app, "athlete.boardResult")
        reveal(app, boardResult)
        logCheck("A1", "\(device) AX3 athlete.boardResult=\"\(boardResult.label)\" frame=\(boardResult.frame)")
        for _ in 0..<4 where boardResult.frame.maxY > app.frame.height * 0.85 { app.swipeUp(velocity: .slow) }
        logCheck("A1", "\(device) AX3 athlete.boardResult scrolled for the shot minY=\(boardResult.frame.minY) maxY=\(boardResult.frame.maxY) screen=\(app.frame.height)")
        XCTAssertLessThanOrEqual(boardResult.frame.maxY, app.frame.height * 0.85, "athlete.boardResult is not whole on screen")
        shot(app, "fr", "A1-athlete-board-results-ax3")
    }

    /// At AX5 the five level chips of the meets list wrap: each is whole on screen with no sideways
    /// scroll, and a tap on the last one chooses it.
    @MainActor
    func testLevelChipsWrapAtAX5() throws {
        let app = launch(Self.ax5)
        let chips = ["all", "regional", "provincial", "national", "international"]
            .map { app.buttons["meets.level.\($0)"] }
        XCTAssertTrue(chips[0].waitForExistence(timeout: 10), "meets.level.all")
        let frames = chips.map(\.frame)
        logCheck("CHIPS", "\(device) AX5 frames=\(frames) screen=\(app.frame)")
        for frame in frames {
            XCTAssertGreaterThanOrEqual(frame.minX, app.frame.minX)
            XCTAssertLessThanOrEqual(frame.maxX, app.frame.maxX)
            XCTAssertGreaterThanOrEqual(frame.height, 44, "touch target height")
        }
        reveal(app, chips[4])
        chips[4].tap()
        XCTAssertTrue(eventually { chips[4].isSelected }, "International is chosen")
        shot(app, "fr", "level-chips-ax5")
    }

    /// A3. At AX5 the month grid of December 2026 stays inside the screen, and the Invitation's days
    /// still open their meet. They are the only days VoiceOver stops on; the 5th, a Saturday, and the
    /// 6th, a Sunday, are in the grid's last and first columns.
    @MainActor
    func testMonthGridFitsAtAX5() throws {
        let app = launch(Self.ax5)
        openTab(app, "tab.calendar")
        let month = app.buttons["Mois"]
        reveal(app, month)
        month.tap()
        XCTAssertTrue(text(app, "décembre 2026").waitForExistence(timeout: 10), "décembre 2026")
        let days = app.buttons.matching(identifier: "calendar.day")
        XCTAssertTrue(eventually { days.count == 3 }, "days: \(days.count)")
        let frames = days.allElementsBoundByIndex.map(\.frame)
        let minX = frames.map(\.minX).min() ?? -1
        let maxX = frames.map(\.maxX).max() ?? .infinity
        let screen = app.frame
        logCheck("A3", "\(device) AX5 days=\(frames.count) minX=\(minX) maxX=\(maxX) screen=\(screen.minX)...\(screen.maxX)")
        XCTAssertGreaterThanOrEqual(minX, screen.minX, "a day runs past the left edge")
        XCTAssertLessThanOrEqual(maxX, screen.maxX, "a day runs past the right edge")
        var first: XCUIElement?
        for date in ["4 décembre 2026", "5 décembre 2026", "6 décembre 2026"] {
            let cell = app.buttons
                .matching(NSPredicate(format: "identifier == 'calendar.day' AND label BEGINSWITH %@", date + ","))
                .firstMatch
            XCTAssertTrue(cell.exists && cell.isEnabled, date)
            XCTAssertTrue(cell.label.hasSuffix("1 compétition, Provincial"), cell.label)
            first = first ?? cell
        }
        let firstDay = try XCTUnwrap(first)
        reveal(app, firstDay)
        shot(app, "fr", "A3-month-ax5")
    }

    /// A3. At AX5, the largest text size, a diver page's bar keeps the back button and the star side
    /// by side, both on screen, the star 44 pt or more each way; a tap still follows and turns the
    /// star on, whose name stays Suivre and the diver's name.
    @MainActor
    func testFollowStarAtAX5() throws {
        let app = launch(Self.ax5)
        openTab(app, "tab.clubs")
        let club = row(app, "clubs.row", "Club aquatique de Val-des-Hérons")
        reveal(app, club)
        club.tap()
        let alice = row(app, "club.athlete", "COURVILLE, Alice")
        reveal(app, alice)
        alice.tap()
        let star = followStar(app)
        XCTAssertTrue(star.waitForExistence(timeout: 10), "athlete.follow")
        let backButton = app.navigationBars.buttons.element(boundBy: 0)
        let window = app.windows.firstMatch.frame
        logCheck(
            "A4",
            "\(device) AX5 bar: back=\"\(backButton.label)\" x=\(Int(backButton.frame.minX))-\(Int(backButton.frame.maxX)) "
                + "star=\"\(star.label)\" x=\(Int(star.frame.minX))-\(Int(star.frame.maxX)) "
                + "size=\(Int(star.frame.width))x\(Int(star.frame.height)) window=\(Int(window.width)) "
                + "hittable back=\(backButton.isHittable) star=\(star.isHittable)")
        XCTAssertNotEqual(backButton.identifier, "athlete.follow", "the back button stays first in the bar")
        XCTAssertTrue(backButton.isHittable, "back button")
        XCTAssertTrue(star.isHittable, "star")
        XCTAssertLessThanOrEqual(backButton.frame.maxX, star.frame.minX, "back button and star do not overlap")
        XCTAssertLessThanOrEqual(star.frame.maxX, window.maxX, "star inside the screen")
        XCTAssertGreaterThanOrEqual(star.frame.width, 44, "touch target width")
        XCTAssertGreaterThanOrEqual(star.frame.height, 44, "touch target height")
        XCTAssertEqual(star.label, "Suivre COURVILLE, Alice")
        XCTAssertFalse(isOn(star), "off before the tap")
        star.tap()
        let selected = eventually { isOn(star) }
        logCheck("A1", "\(device) AX5 after the tap: label=\"\(star.label)\" on=\(isOn(star))")
        XCTAssertTrue(selected, "on after the tap")
        XCTAssertEqual(star.label, "Suivre COURVILLE, Alice", "the same name once followed")
        shot(app, "fr", "a3-largest-type")
    }

    /// A4. At the default size a row's label starts with the rank: "Rang 1" for Alice, "Rang 2" with
    /// "Visiteur" for Chloé, "Hors concours" for Zoé, "Rang 1" on Alice's newest result, and
    /// "Rank 1" in English. Each ends with its total, named: "Total 78.20".
    @MainActor
    func testRanksReadAsRang() throws {
        let app = launch()
        openOmniumEvent(app, Self.girls1m)
        let alice = row(app, "event.row", "COURVILLE, Alice")
        let chloe = row(app, "event.row", "VERVILLE, Chloé")
        let zoe = row(app, "event.row", "BOISJOLI, Zoé")
        XCTAssertTrue(alice.waitForExistence(timeout: 10), "Alice")
        XCTAssertTrue(chloe.exists && zoe.exists, "Chloé and Zoé")
        logCheck("A4", "\(device) fr alice=\"\(alice.label)\"")
        logCheck("A4", "\(device) fr chloe=\"\(chloe.label)\"")
        logCheck("A4", "\(device) fr zoe=\"\(zoe.label)\"")
        XCTAssertTrue(alice.label.hasPrefix("Rang 1, COURVILLE, Alice"), alice.label)
        XCTAssertTrue(alice.label.hasSuffix(", Total 78.20"), alice.label)
        XCTAssertTrue(zoe.label.hasSuffix(", Total 55.00"), zoe.label)
        XCTAssertTrue(chloe.label.contains("Rang 2") && chloe.label.contains("Visiteur"), chloe.label)
        XCTAssertTrue(zoe.label.hasPrefix("Hors concours"), zoe.label)

        alice.tap()
        let diver = row(app, "entry.diver", "COURVILLE, Alice")
        reveal(app, diver)
        diver.tap()
        let newest = element(app, "athlete.result")
        XCTAssertTrue(newest.waitForExistence(timeout: 10), "athlete.result")
        logCheck("A4", "\(device) fr athlete.result=\"\(newest.label)\"")
        XCTAssertTrue(newest.label.contains("Rang 1"), newest.label)
        XCTAssertTrue(newest.label.hasSuffix(", Total 78.20"), newest.label)
        app.terminate()

        let english = launch(language: "en")
        openOmniumEvent(english, Self.girls1mEn)
        let aliceEn = row(english, "event.row", "COURVILLE, Alice")
        XCTAssertTrue(aliceEn.waitForExistence(timeout: 10), "Alice in English")
        logCheck("A4", "\(device) en alice=\"\(aliceEn.label)\"")
        XCTAssertTrue(aliceEn.label.hasPrefix("Rank 1, COURVILLE, Alice"), aliceEn.label)
        XCTAssertTrue(aliceEn.label.hasSuffix(", Total 78.20"), aliceEn.label)
    }

    /// An event's row ends with its number of entries and what they are: divers, or a synchro's pairs.
    @MainActor
    func testEventCountsAreNamed() throws {
        for (language, counts) in [("fr", ["3 plongeurs", "1 duo"]), ("en", ["3 divers", "1 pair"])] {
            let app = launch(language: language)
            openOmnium(app)
            for count in counts {
                XCTAssertTrue(row(app, "meet.event", ", \(count)").waitForExistence(timeout: 10), count)
            }
            app.terminate()
        }
    }

    /// A5. The ranking with one visitor and one exhibition entry ends with the legend, HC first, in
    /// French and in English.
    @MainActor
    func testRankingLegend() throws {
        let app = launch()
        openOmniumEvent(app, Self.girls1m)
        let legend = element(app, "event.legend")
        reveal(app, legend)
        logCheck("A5", "\(device) fr legend=\"\(legend.label)\"")
        XCTAssertEqual(legend.label, "HC — Hors concours · V — Visiteur")
        shot(app, "fr", "A5-event-legend")
        app.terminate()

        let english = launch(language: "en")
        openOmniumEvent(english, Self.girls1mEn)
        let legendEn = element(english, "event.legend")
        reveal(english, legendEn)
        logCheck("A5", "\(device) en legend=\"\(legendEn.label)\"")
        XCTAssertEqual(legendEn.label, "EX — Exhibition · V — Visitor")
    }

    /// A5. With the event reply replaced by the standings-only one, whose rows are all ranked, there
    /// is no legend.
    @MainActor
    func testNoLegendWhenEveryRowIsRanked() throws {
        let folder = try fixtureCopy("diveten-a11y-standings")
        try FileManager.default.removeItem(at: folder.appending(path: "event.json"))
        try FileManager.default.copyItem(
            at: folder.appending(path: "event-standings.json"), to: folder.appending(path: "event.json"))
        let app = launch(fixtures: folder.path(percentEncoded: false))
        openOmniumEvent(app, Self.girls1m)
        let rows = app.descendants(matching: .any).matching(identifier: "event.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "event.row")
        XCTAssertTrue(element(app, "event.standingsNote").exists, "the standings-only reply")
        let hasLegend = element(app, "event.legend").exists
        logCheck("A5", "\(device) standings-only rows=\(rows.count) legend=\(hasLegend ? "present" : "absent")")
        XCTAssertFalse(hasLegend, "event.legend")
    }

    /// A6. The Omnium has girls' and mixed events: Toutes, Filles and Mixte, no Garçons; in English
    /// All, Girls and Mixed.
    @MainActor
    func testSexFilterOffersTheMeetsSexes() throws {
        let app = launch()
        openOmnium(app)
        XCTAssertTrue(eventually { self.segments(app, Self.sexesFr).count == 3 }, "\(segments(app, Self.sexesFr))")
        let fr = segments(app, Self.sexesFr)
        logCheck("A6", "\(device) fr segments=\(fr)")
        XCTAssertEqual(fr, ["Toutes", "Filles", "Mixte"])
        shot(app, "fr", "A6-meet-filter")
        app.terminate()

        let english = launch(language: "en")
        openOmnium(english)
        XCTAssertTrue(eventually { self.segments(english, Self.sexesEn).count == 3 }, "\(segments(english, Self.sexesEn))")
        let en = segments(english, Self.sexesEn)
        logCheck("A6", "\(device) en segments=\(en)")
        XCTAssertEqual(en, ["All", "Girls", "Mixed"])
    }

    /// A6. With the mixed event changed to a boys' event: Toutes, Filles and Garçons, no Mixte.
    @MainActor
    func testSexFilterWithBoysInPlaceOfMixed() throws {
        let fixtures = try meetCopy(secondEventSex: "M")
        let app = launch(fixtures: fixtures)
        openOmnium(app)
        XCTAssertTrue(eventually { self.segments(app, Self.sexesFr).count == 3 }, "\(segments(app, Self.sexesFr))")
        let boys = segments(app, Self.sexesFr)
        logCheck("A6", "\(device) boys segments=\(boys)")
        XCTAssertEqual(boys, ["Toutes", "Filles", "Garçons"])
    }

    /// A6. With both events girls': no filter, and both events listed.
    @MainActor
    func testNoSexFilterWithOneSex() throws {
        let fixtures = try meetCopy(secondEventSex: "F")
        let app = launch(fixtures: fixtures)
        openOmnium(app)
        let events = app.descendants(matching: .any).matching(identifier: "meet.event")
        XCTAssertTrue(eventually { events.count == 2 }, "events: \(events.count)")
        let hasFilter = element(app, "meet.filter").exists
        logCheck("A6", "\(device) girls-only filter=\(hasFilter ? "present" : "absent") events=\(events.count) segments=\(segments(app, Self.sexesFr))")
        XCTAssertFalse(hasFilter, "meet.filter")
        XCTAssertEqual(segments(app, Self.sexesFr), [])
    }

    /// A7. A calendar link is read with its meet: "Invitation, Invitation de Noël de Sainte-Ondine",
    /// and the past Coupe's first link "Résultats, Coupe d'automne de Val-des-Hérons".
    @MainActor
    func testCalendarLinksNameTheirMeet() throws {
        let app = launch()
        openTab(app, "tab.calendar")
        let invitation = row(app, "calendar.link", "Invitation de Noël de Sainte-Ondine")
        XCTAssertTrue(invitation.waitForExistence(timeout: 10), "the Invitation's link")
        logCheck("A7", "\(device) invitation=\"\(invitation.label)\"")
        XCTAssertEqual(invitation.label, "Invitation, Invitation de Noël de Sainte-Ondine")
        let coupe = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier == 'calendar.link' AND label ENDSWITH %@", ", Coupe d'automne de Val-des-Hérons"))
            .firstMatch
        for _ in 0..<4 where !coupe.exists { app.swipeUp() }
        XCTAssertTrue(coupe.exists, "the Coupe's links")
        logCheck("A7", "\(device) coupe=\"\(coupe.label)\"")
        XCTAssertEqual(coupe.label, "Résultats, Coupe d'automne de Val-des-Hérons")
    }

    /// A1. At AX5, the largest text size, Alice's row in Athlètes' followed list leads with her name
    /// and her newest meet and event, with the rank and total on the line under them, as the other
    /// rows do; the row stays inside the screen.
    @MainActor
    func testFollowedRowStacksAtAX5() throws {
        let app = launch(Self.ax5, follows: [UITestData.alice])
        openTab(app, "tab.athletes")
        let alice = row(app, "athletes.followed", "COURVILLE, Alice")
        reveal(app, alice)
        let screen = app.frame
        logCheck(
            "A1",
            "\(device) AX5 athletes.followed=\"\(alice.label)\" frame=\(alice.frame) screen=\(screen.minX)...\(screen.maxX)")
        XCTAssertTrue(alice.label.hasPrefix("COURVILLE, Alice"), alice.label)
        XCTAssertTrue(alice.label.contains("Rang 1"), alice.label)
        XCTAssertTrue(alice.label.contains("78.20"), alice.label)
        XCTAssertGreaterThanOrEqual(alice.frame.minX, screen.minX, "the row runs past the left edge")
        XCTAssertLessThanOrEqual(alice.frame.maxX, screen.maxX, "the row runs past the right edge")
        shot(app, "fr", "a1-followed-row-ax5")
    }

    /// Athlètes, then Alice's page from the followed list; the app was launched following Alice.
    @MainActor
    private func openFollowedAlice(_ app: XCUIApplication) {
        openTab(app, "tab.athletes")
        let alice = row(app, "athletes.followed", "COURVILLE, Alice")
        reveal(app, alice)
        alice.tap()
        XCTAssertTrue(element(app, "athlete.list").waitForExistence(timeout: 10), "athlete.list")
    }

    /// A fixture copy whose diver reply makes Alice a visitor at the Omnium (rank 1 kept) and an
    /// exhibition entry at the Invitation (no rank); its path.
    @MainActor
    private func diverTagsCopy() throws -> String {
        let folder = try fixtureCopy("diveten-a11y-diver-tags")
        let file = folder.appending(path: "athlete.json")
        var athlete = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        var results = try XCTUnwrap(athlete["results"] as? [[String: Any]])
        XCTAssertEqual(results.count, 2)
        var visitor = try XCTUnwrap(results[0]["entry"] as? [String: Any])
        visitor["status"] = "visitor"
        results[0]["entry"] = visitor
        var exhibition = try XCTUnwrap(results[1]["entry"] as? [String: Any])
        exhibition["status"] = "exhibition"
        exhibition["rank"] = NSNull()
        results[1]["entry"] = exhibition
        athlete["results"] = results
        try JSONSerialization.data(withJSONObject: athlete).write(to: file)
        logCheck(
            "A2",
            "\(device) fixture copy \(folder.lastPathComponent)/athlete.json results[0] status=visitor rank=1, results[1] status=exhibition rank=null")
        return folder.path(percentEncoded: false)
    }

    /// A2. A diver's page whose results show V or HC ends with the same legend as a ranking, HC
    /// first, above the privacy note, by meet and by board. Alice's page on the plain fixtures,
    /// whose results are all ranked, has none.
    @MainActor
    func testDiverPageLegend() throws {
        let privacy = "Pour masquer ce profil, demandez à la personne qui vous a invité."
        let plain = launch(follows: [UITestData.alice])
        openFollowedAlice(plain)
        reveal(plain, text(plain, privacy))
        let plainLegend = element(plain, "athlete.legend").exists
        logCheck("A2", "\(device) all results ranked: legend=\(plainLegend ? "present" : "absent")")
        XCTAssertFalse(plainLegend, "athlete.legend")
        plain.terminate()

        let fixtures = try diverTagsCopy()
        let app = launch(follows: [UITestData.alice], fixtures: fixtures)
        openFollowedAlice(app)
        reveal(app, text(app, privacy))
        let legend = element(app, "athlete.legend")
        reveal(app, legend)
        logCheck("A2", "\(device) fr by meet legend=\"\(legend.label)\"")
        XCTAssertEqual(legend.label, "HC — Hors concours · V — Visiteur")
        shot(app, "fr", "a2-diver-legend")

        let byBoard = app.buttons["Par tremplin"]
        reveal(app, byBoard)
        byBoard.tap()
        reveal(app, text(app, privacy))
        let boardLegend = element(app, "athlete.legend")
        reveal(app, boardLegend)
        logCheck("A2", "\(device) fr by board legend=\"\(boardLegend.label)\"")
        XCTAssertEqual(boardLegend.label, "HC — Hors concours · V — Visiteur")
    }
}
