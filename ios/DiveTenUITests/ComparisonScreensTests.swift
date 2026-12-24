import XCTest

/// Opens each screen that compares totals once, in French and English, taps what leads on from it and
/// keeps a picture: Personal Bests, a result's mark, the progress chart, the places of a personal
/// best, the season ranking and two divers side by side. The replies are the repo's fixtures with
/// more rows, long names and ties (`ComparisonFixtures`), as a real diver's are.
final class ComparisonScreensTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private func eachLanguage(_ body: (XCUIApplication, String) -> Void) throws {
        let fixtures = try comparisonFixtures()
        for language in ["fr", "en"] {
            let app = launch(
                language: language, follows: [UITestData.alice], fixtures: fixtures.path(percentEncoded: false))
            XCTAssertTrue(element(app, "meets.row").waitForExistence(timeout: 10))
            body(app, language)
        }
    }

    @MainActor
    private func openAlice(_ app: XCUIApplication) {
        openTab(app, "tab.athletes")
        tap(app, "athletes.followed")
        XCTAssertTrue(element(app, "athlete.list").waitForExistence(timeout: 10), "athlete.list")
    }

    @MainActor
    private func tap(_ app: XCUIApplication, _ id: String, _ text: String? = nil) {
        let target = text.map { row(app, id, $0) } ?? element(app, id)
        reveal(app, target)
        target.tap()
    }

    @MainActor
    private func assertShows(_ app: XCUIApplication, _ id: String) {
        XCTAssertTrue(element(app, id).waitForExistence(timeout: 10), id)
    }

    @MainActor
    func testPersonalBestsPage() throws {
        try eachLanguage { app, language in
            openAlice(app)
            tap(app, "athlete.personalBests")
            assertShows(app, "bests.total")
            shot(app, language, "personal-bests")
            app.buttons[language == "fr" ? "Plate-forme" : "Platform"].tap()
            XCTAssertTrue(row(app, "bests.total", "7.5\u{00A0}m").waitForExistence(timeout: 5))
            shot(app, language, "personal-bests-platform")
            element(app, "bests.year").tap()
            app.buttons["2025"].tap()
            XCTAssertTrue(row(app, "bests.total", "171.30").waitForExistence(timeout: 5))
            shot(app, language, "personal-bests-2025")
            tap(app, "bests.dive")
            assertShows(app, "entry.list")
            back(app)
            tap(app, "bests.total")
            assertShows(app, "place.list")
        }
    }

    @MainActor
    func testPersonalBestMarkOnAResult() throws {
        try eachLanguage { app, language in
            openAlice(app)
            tap(app, "athlete.result")
            assertShows(app, "entry.place")
            let mark = language == "fr" ? "Record personnel" : "Personal best"
            XCTAssertTrue(
                app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", mark))
                    .firstMatch.exists)
            shot(app, language, "result-mark")
            tap(app, "entry.place")
            assertShows(app, "place.list")
        }
    }

    @MainActor
    func testProgressChart() throws {
        try eachLanguage { app, language in
            openAlice(app)
            let title = app.buttons[language == "fr" ? "Progression" : "Progress"].firstMatch
            XCTAssertTrue(title.waitForExistence(timeout: 5), "progress row")
            title.tap()
            let last = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "215.45")).firstMatch
            XCTAssertTrue(last.waitForExistence(timeout: 5), "the first line's last total")
            shot(app, language, "progress-chart")
            app.swipeUp()
            shot(app, language, "progress-chart-end")
        }
    }

    @MainActor
    func testPlacesOfAPersonalBest() throws {
        try eachLanguage { app, language in
            openAlice(app)
            tap(app, "athlete.personalBests")
            tap(app, "bests.total")
            assertShows(app, "place.ageGroup")
            XCTAssertTrue(element(app, "place.club").label.contains("CAVH"))
            XCTAssertTrue(element(app, "place.ageGroup").label.contains(language == "fr" ? "égalité" : "tied"))
            shot(app, language, "place")
            tap(app, "place.dives")
            assertShows(app, "entry.list")
        }
    }

    @MainActor
    func testSeasonRanking() throws {
        try eachLanguage { app, language in
            tap(app, "meets.ranking")
            assertShows(app, "rankings.row")
            XCTAssertTrue(element(app, "rankings.row").label.contains("Total "), element(app, "rankings.row").label)
            shot(app, language, "season-ranking")
            app.swipeUp()
            shot(app, language, "season-ranking-end")
            for _ in 0..<3 { app.swipeDown() }
            element(app, "rankings.season").tap()
            XCTAssertTrue(app.buttons["2024-2025"].waitForExistence(timeout: 5))
            shot(app, language, "season-ranking-seasons")
            app.buttons["2024-2025"].tap()
            element(app, "rankings.group").tap()
            app.buttons["Open"].tap()
            XCTAssertTrue(row(app, "rankings.row", "TREMBLAY-LAFLAMME").waitForExistence(timeout: 5))
            shot(app, language, "season-ranking-pairs")
            tap(app, "rankings.row")
            assertShows(app, "entry.list")
            let finalRank = app.descendants(matching: .any)
                .matching(NSPredicate(format: "label CONTAINS %@", language == "fr" ? "Rang final" : "Final rank"))
                .firstMatch
            XCTAssertTrue(finalRank.label.contains("Total "), finalRank.label)
            back(app)
            assertShows(app, "rankings.row")
        }
    }

    @MainActor
    func testTwoDiversSideBySide() throws {
        try eachLanguage { app, language in
            openAlice(app)
            tap(app, "athlete.compare")
            let field = element(app, "compare.search")
            XCTAssertTrue(field.waitForExistence(timeout: 10), "compare.search")
            shot(app, language, "compare-pick")
            field.tap()
            field.typeText("verv")
            assertShows(app, "compare.candidate")
            shot(app, language, "compare-pick-found")
            element(app, "compare.candidate").tap()
            assertShows(app, "compare.total")
            XCTAssertTrue(element(app, "compare.total").label.contains("Total "), element(app, "compare.total").label)
            shot(app, language, "compare")
            tap(app, "compare.total")
            assertShows(app, "entry.list")
            // A screen opened from the result stays open, then all the way back.
            tap(app, "entry.dive")
            assertShows(app, "dive.list")
            Thread.sleep(forTimeInterval: 2)
            // A cell of it: iPadOS reports a full-screen list itself as not hittable.
            XCTAssertTrue(element(app, "dive.list").cells.firstMatch.isHittable, "the dive's page stays open")
            back(app)
            assertShows(app, "entry.list")
            back(app)
            assertShows(app, "compare.total")
            app.swipeUp()
            shot(app, language, "compare-medals")
            app.swipeUp()
            app.swipeUp()
            shot(app, language, "compare-meets")
            // One row, two links: the second diver's result has no dives and opens its event.
            tap(app, "compare.result", "70.35")
            assertShows(app, "event.list")
            back(app)
            tap(app, "compare.result", "78.20")
            assertShows(app, "entry.list")
            back(app)
            assertShows(app, "compare.result")
        }
    }

    /// The chart's months follow the language chosen in Réglages, not the phone's: a picture, as the
    /// axis has no accessibility text.
    @MainActor
    func testProgressChartInTheChosenLanguage() throws {
        let fixtures = try comparisonFixtures()
        let app = launch(
            ["-language", "fr"], language: "en", follows: [UITestData.alice],
            fixtures: fixtures.path(percentEncoded: false))
        openAlice(app)
        app.buttons["Progression"].firstMatch.tap()
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "215.45")).firstMatch
                .waitForExistence(timeout: 5))
        shot(app, "fr", "progress-chart-english-phone")
    }

    /// The six screens at the largest text size, in French, with the menus of the two that have them.
    @MainActor
    func testLargestText() throws {
        let fixtures = try comparisonFixtures()
        let app = launch(
            ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"],
            follows: [UITestData.alice], fixtures: fixtures.path(percentEncoded: false))
        tap(app, "meets.ranking")
        assertShows(app, "rankings.list")
        reveal(app, element(app, "rankings.board"))
        shot(app, "fr", "largest-season-ranking")
        element(app, "rankings.group").tap()
        app.buttons["Open"].tap()
        XCTAssertTrue(eventually { self.element(app, "rankings.group").label.contains("Open") }, "the group shows")
        reveal(app, element(app, "rankings.row"))
        shot(app, "fr", "largest-season-ranking-row")
        tap(app, "rankings.row")
        assertShows(app, "entry.list")
        shot(app, "fr", "largest-result-mark")
        openAlice(app)
        tap(app, "athlete.personalBests")
        assertShows(app, "bests.list")
        shot(app, "fr", "largest-personal-bests")
        element(app, "bests.year").tap()
        app.buttons["2025"].tap()
        XCTAssertTrue(eventually { self.element(app, "bests.year").label.contains("2025") }, "the year shows")
        tap(app, "bests.total")
        assertShows(app, "place.list")
        shot(app, "fr", "largest-place")
        app.swipeUp()
        shot(app, "fr", "largest-place-end")
        back(app)
        back(app)
        let progress = app.buttons["Progression"].firstMatch
        reveal(app, progress)
        progress.tap()
        app.swipeUp()
        shot(app, "fr", "largest-progress-chart")
        tap(app, "athlete.compare")
        let field = element(app, "compare.search")
        XCTAssertTrue(field.waitForExistence(timeout: 10), "compare.search")
        field.tap()
        field.typeText("verv")
        tap(app, "compare.candidate")
        assertShows(app, "compare.list")
        app.swipeUp()
        shot(app, "fr", "largest-compare")
    }
}

// MARK: - Fixtures

extension XCTestCase {
    /// A copy of the fixtures whose comparison replies hold several boards, seasons, ties, a pair and
    /// long names; the repo's hold one total and an empty progress chart. Every name is made up.
    @MainActor
    fileprivate func comparisonFixtures() throws -> URL {
        let folder = try fixtureCopy("comparison")
        try ComparisonFixtures.write(to: folder)
        return folder
    }
}

private enum ComparisonFixtures {
    typealias JSON = [String: Any]

    static let meets: [(slug: String, name: String, start: String, end: String)] = [
        (String(repeating: "5ad1", count: 16), "Omnium de Sainte-Ondine 2026", "2026-02-12", "2026-02-15"),
        (
            String(repeating: "b0a2", count: 16), "Invitation d'automne de Val-des-Hérons 2025", "2025-11-21",
            "2025-11-23"
        ),
        (
            String(repeating: "c3d4", count: 16), "Championnat provincial de développement par groupe d'âge 2025",
            "2025-04-30", "2025-05-04"
        ),
    ]
    static var alice: JSON { ["id": UITestData.alice, "name": "COURVILLE, Alice"] }
    static var long: JSON {
        ["id": "00000000-0000-4000-8000-000000000003", "name": "VERVILLE-BEAUCHEMIN, Marie-Chloé"]
    }
    static let names = [
        "COURVILLE, Alice", "VERVILLE-BEAUCHEMIN, Marie-Chloé", "OUELLET, Zoé", "SAINT-ARNAUD, Éloïse",
        "LI, An", "DESROCHERS-LAFONTAINE, Anne-Frédérique",
    ]

    static func result(
        _ meet: Int, _ board: String, _ total: Double, group: String = "13-14", sex: String = "F",
        club: String = "CAVH", rank: Int = 1
    ) -> JSON {
        let meet = meets[meet]
        let word = sex == "F" ? "Filles" : sex == "M" ? "Garçons" : "Mixte"
        return [
            "meet": ["slug": meet.slug, "name": meet.name, "startDate": meet.start, "endDate": meet.end],
            "event": [
                "ordinal": 1, "title": "\(word) \(group) ans \(board) Finale", "sex": sex, "ageGroup": group,
                "apparatus": board, "round": "final",
            ] as JSON,
            "entry": [
                "ordinal": 1, "rank": rank, "total": total, "status": "ranked", "club": club,
                "clubId": "00000000-0000-4000-8000-0000000000c1", "hasDives": true,
            ] as JSON,
        ]
    }

    static func total(
        _ meet: Int, _ board: String, _ points: Double, dives: Int = 6, heights: [String] = [],
        group: String = "13-14"
    ) -> JSON {
        [
            "board": board, "mixed": false, "dives": dives, "heights": heights, "ageGroup": group,
            "city": "Sainte-Ondine", "result": result(meet, board, points, group: group),
        ]
    }

    static func dive(_ meet: Int, _ board: String, _ code: String, _ points: Double, height: String? = nil) -> JSON {
        [
            "board": board, "code": code, "height": height.map { $0 as Any } ?? NSNull(), "points": points,
            "result": result(meet, board, 200),
        ]
    }

    static func list(
        _ board: String, dives: Int, group: String, sex: String, heights: [String] = [], totals: [(Int, Double)]
    ) -> JSON {
        let rows = totals.enumerated().map { index, ranked -> JSON in
            let pair = board.hasPrefix("synchro")
            let athletes: [JSON] =
                pair
                ? [
                    ["id": "00000000-0000-4000-8000-00000000001\(index)", "name": "TREMBLAY-LAFLAMME, Rose"],
                    ["id": "00000000-0000-4000-8000-00000000002\(index)", "name": names[index]],
                ]
                : [["id": "00000000-0000-4000-8000-00000000000\(index + 1)", "name": names[index % names.count]]]
            return [
                "rank": ranked.0, "athletes": athletes, "total": ranked.1, "city": "Sainte-Ondine",
                "result": result(index % 3, board, ranked.1, group: group, sex: sex, rank: ranked.0),
            ]
        }
        return [
            "sex": sex, "apparatus": board, "mixed": false, "ageGroup": group, "dives": dives, "heights": heights,
            "rows": rows,
        ]
    }

    static func write(to folder: URL) throws {
        func read(_ name: String) throws -> JSON {
            let data = try Data(contentsOf: folder.appending(path: name))
            return try JSONSerialization.jsonObject(with: data) as? JSON ?? [:]
        }
        func save(_ name: String, _ json: JSON) throws {
            try JSONSerialization.data(withJSONObject: json).write(to: folder.appending(path: name))
        }

        var athlete = try read("athlete.json")
        athlete["progress"] = [
            [
                "board": "1m", "mixed": false, "dives": 6, "heights": [String](), "ageGroup": "13-14",
                "results": [result(2, "1m", 171.3), result(1, "1m", 188.05), result(0, "1m", 215.45)],
            ] as JSON,
            [
                "board": "platform", "mixed": false, "dives": 5, "heights": ["5M", "7.5M"], "ageGroup": "13-14",
                "results": [result(1, "platform", 190.15), result(0, "platform", 184.6)],
            ] as JSON,
        ] as [JSON]
        try save("athlete.json", athlete)

        let allTotals = [
            total(0, "1m", 215.45), total(1, "1m", 188.05, dives: 5, group: "11-12"), total(1, "3m", 200.5),
            total(0, "platform", 190.15, dives: 5, heights: ["5M", "7.5M"]),
        ]
        let dives = [
            dive(0, "1m", "103B", 41.6), dive(0, "1m", "5132D", 46.2), dive(1, "3m", "305C", 50.4),
            dive(0, "platform", "612B", 44.1, height: "7.5M"),
        ]
        try save(
            "athlete-bests.json",
            [
                "athlete": alice,
                "periods": [
                    ["year": NSNull(), "totals": allTotals, "dives": dives] as JSON,
                    ["year": 2026, "totals": [allTotals[0]], "dives": [dives[0]]] as JSON,
                    ["year": 2025, "totals": [total(2, "1m", 171.3)], "dives": [dive(2, "1m", "103B", 38.4)]] as JSON,
                ],
            ])

        var place = try read("athlete-place.json")
        place["total"] = total(0, "1m", 215.45)
        place["ageGroup"] = ["place": 4, "of": 127, "tied": true] as JSON
        place["club"] = ["name": "CAVH", "place": 2, "of": 9, "tied": false] as JSON
        try save("athlete-place.json", place)

        try save(
            "rankings.json",
            [
                "season": "2025-2026", "seasons": ["2025-2026", "2024-2025"],
                "lists": [
                    list(
                        "1m", dives: 6, group: "13-14", sex: "F",
                        totals: [(1, 215.45), (2, 201), (2, 201), (4, 188.05), (5, 171.3), (6, 99.9)]),
                    list("1m", dives: 5, group: "13-14", sex: "F", totals: [(1, 160.2), (2, 158)]),
                    list("1m", dives: 6, group: "13-14", sex: "M", totals: [(1, 230.75)]),
                    list(
                        "platform", dives: 5, group: "13-14", sex: "F", heights: ["5M", "7.5M"],
                        totals: [(1, 190.15), (2, 184.6)]),
                    list("synchro_3m", dives: 5, group: "Open", sex: "F", totals: [(1, 250.2), (2, 240.1)]),
                ],
            ])

        var compare = try read("compare.json")
        compare["athletes"] = [alice, long]
        let rows: [JSON] = [
            ["totals": [total(0, "1m", 215.45), total(1, "1m", 201)]],
            [
                "totals": [
                    total(0, "platform", 190.15, dives: 5, heights: ["5M", "7.5M"]), NSNull(),
                ] as [Any]
            ],
            ["totals": [NSNull(), total(2, "3m", 171.3)] as [Any]],
        ]
        compare["personalBests"] = rows
        compare["seasons"] = [
            ["season": "2025-2026", "personalBests": [rows[0]]] as JSON,
            ["season": "2024-2025", "personalBests": [rows[2]]] as JSON,
        ]
        try save("compare.json", compare)
    }
}
