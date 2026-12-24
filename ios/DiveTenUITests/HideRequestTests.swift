import XCTest

/// The button at the foot of a diver's page that asks to hide the profile.
final class HideRequestTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    /// The button says a person answers and nothing is hidden by the tap. Cancelling sends nothing;
    /// sending puts the outcome where the button was.
    @MainActor
    func testAskingToHideAProfile() {
        let app = launch(follows: [UITestData.alice])
        let button = openButton(app)
        XCTAssertTrue(
            button.label.contains("Une personne lit votre demande et répond par courriel. Rien n'est masqué d'ici là."),
            button.label)

        button.tap()
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 10), "alert")
        XCTAssertTrue(alert.buttons["Envoyer et retirer ma connexion"].exists)
        alert.buttons["Annuler"].tap()
        XCTAssertFalse(element(app, "athlete.hide.status").exists)

        button.tap()
        XCTAssertTrue(alert.waitForExistence(timeout: 10), "alert")
        alert.buttons["Envoyer la demande"].tap()
        let status = element(app, "athlete.hide.status")
        XCTAssertTrue(status.waitForExistence(timeout: 10), "athlete.hide.status")
        XCTAssertEqual(
            status.label, "Demande envoyée. Rien n'est encore masqué : une personne la lit et répond par courriel.")
        XCTAssertFalse(element(app, "athlete.hide").exists, "athlete.hide")
        shot(app, "fr", "hide-request-sent")
    }

    /// A server that cannot take requests yet: the app says sending waits for the server update, that
    /// nothing was sent, and keeps the button.
    @MainActor
    func testServerWithoutHideRequestsSaysNothingWasSent() {
        let app = launch(["-ui-testing-hide-unavailable"], language: "en", follows: [UITestData.alice])
        let button = openButton(app)
        button.tap()
        let send = app.alerts.firstMatch.buttons["Send request"]
        XCTAssertTrue(send.waitForExistence(timeout: 10), "Send request")
        send.tap()
        let status = element(app, "athlete.hide.status")
        XCTAssertTrue(status.waitForExistence(timeout: 10), "athlete.hide.status")
        XCTAssertEqual(
            status.label,
            "Sending works only once DiveTen's server update is live. This is not a fault: nothing was sent. To ask now, see diveten.com/support."
        )
        XCTAssertTrue(element(app, "athlete.hide").exists, "athlete.hide")
        shot(app, "en", "hide-request-unavailable")
    }

    /// Alice's page, from Athlètes, scrolled to the button.
    @MainActor
    private func openButton(_ app: XCUIApplication) -> XCUIElement {
        openTab(app, "tab.athletes")
        let followed = row(app, "athletes.followed", "COURVILLE, Alice")
        reveal(app, followed)
        followed.tap()
        XCTAssertTrue(element(app, "athlete.list").waitForExistence(timeout: 10), "athlete.list")
        let button = element(app, "athlete.hide")
        reveal(app, button)
        return button
    }
}
