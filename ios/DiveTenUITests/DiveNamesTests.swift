import XCTest

/// Each dive row shows the dive's plain name under its code, in the app's language, and VoiceOver
/// reads the name right after the code. The fixture entry's dives are 103B, 5132D and 201C.
final class DiveNamesTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testDiveRowsReadTheirNames() throws {
        let cases: [(language: String, labels: [(code: String, text: String)])] = [
            ("fr", [
                ("103B", "103B, Avant 1½ saut périlleux, carpé, DD "),
                ("5132D", "5132D, Avant 1½ saut périlleux avec 1 vrille, libre, DD "),
                ("201C", "201C, Plongeon arrière, groupé, DD "),
            ]),
            ("en", [
                ("103B", "103B, Forward 1½ somersaults, pike, DD "),
                ("5132D", "5132D, Forward 1½ somersaults 1 twist, free, DD "),
                ("201C", "201C, Back dive, tuck, DD "),
            ]),
        ]
        let device = isPhone ? "iphone" : "ipad"
        for item in cases {
            let app = launch(language: item.language, follows: [UITestData.mergedAlice, UITestData.hugo])
            openTab(app, "tab.athletes")
            let alice = row(app, "athletes.followed", "COURVILLE, Alice")
            XCTAssertTrue(alice.waitForExistence(timeout: 10), "COURVILLE, Alice")
            alice.tap()
            let newest = element(app, "athlete.result")
            XCTAssertTrue(newest.waitForExistence(timeout: 10), "athlete.result")
            newest.tap()
            for expected in item.labels {
                let dive = row(app, "entry.dive", expected.code)
                XCTAssertTrue(dive.waitForExistence(timeout: 10), expected.code)
                logCheck("A3", "\(device) \(item.language) entry.dive=\"\(dive.label)\"")
                XCTAssertTrue(dive.label.contains(expected.text), dive.label)
            }
            shot(app, item.language, "a3-dives")
            app.terminate()
        }
    }
}
