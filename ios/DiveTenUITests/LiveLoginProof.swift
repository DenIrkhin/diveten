import XCTest

/// Not a check: the proof that one tap on "Sign in" opens the real Cloudflare Access login. It loads
/// the live login page and types nothing, so nobody signs in. It runs only with
/// `TEST_RUNNER_DIVETEN_LIVE_LOGIN=1` in the environment of `xcodebuild test`, on a simulator whose
/// keychain holds no DiveTen token (ios/README.md); otherwise it is skipped.
final class LiveLoginProof: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    func testOneTapOpensTheAccessLogin() throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["DIVETEN_LIVE_LOGIN"] == "1",
            "Set TEST_RUNNER_DIVETEN_LIVE_LOGIN=1 to open the live login.")
        let device = isPhone ? "diveten-iPhone" : "diveten-iPad"
        // No -ui-testing: the app reads the Keychain and opens the real login. -language system
        // overrides a language an earlier UI test left saved.
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-language", "system"]
        app.launch()
        let start = app.buttons["signin.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10), "signin.start: the simulator's keychain must hold no token")
        start.tap()

        // Safari's login sheet runs in its own process; its page may also show in the app's tree.
        // A label match on any element fires while the page is still blank (stop-2: the sheet's
        // title arrives before the page body renders). So wait until the heading's text and a
        // passkey control of the page are on screen and hittable, then let the page paint.
        let safari = XCUIApplication(bundleIdentifier: "com.apple.SafariViewService")
        let headingLabel = NSPredicate(format: "label ==[c] %@", "Log in to DiveTen")
        let passkeyLabel = NSPredicate(format: "label CONTAINS[c] %@", "passkey")
        var heading: XCUIElement?
        var passkey: XCUIElement?
        let rendered = eventually(timeout: 45) {
            for tree in [safari, app] {
                let text = tree.staticTexts.matching(headingLabel).firstMatch
                let control = [tree.links.matching(passkeyLabel).firstMatch, tree.buttons.matching(passkeyLabel).firstMatch]
                    .first { $0.exists && $0.isHittable }
                if text.exists, text.isHittable, let control {
                    heading = text
                    passkey = control
                    return true
                }
            }
            return false
        }
        Thread.sleep(forTimeInterval: 1)
        shot(app, "en", "live-login", screen: true)
        let headingFrame = heading.map { "\($0.frame)" } ?? "none"
        logCheck(
            "A2",
            "\(device) live taps=1 login_heading=\(rendered) heading_frame=\(headingFrame) passkey=\"\(passkey?.label ?? "none")\"")
        XCTAssertTrue(rendered, "\"Log in to DiveTen\" and a passkey control on screen")

        let close = NSPredicate(format: "label IN %@", ["Cancel", "Close", "Done"])
        let found = [safari, app].map { $0.buttons.matching(close).firstMatch }.first { $0.exists }
        let closeButton = try XCTUnwrap(found, "Safari's Cancel")
        let tapped = closeButton.label
        closeButton.tap()
        let back = element(app, "signin.welcome").waitForExistence(timeout: 10)
            && eventually { start.isEnabled }
        let errorShown = app.staticTexts["signin.error"].exists
        shot(app, "en", "live-cancelled", screen: true)
        logCheck("A3", "\(device) live tapped=\"\(tapped)\" welcome=\(back) signin.error=\(errorShown)")
        XCTAssertTrue(back, "signin.welcome after Cancel")
        XCTAssertFalse(errorShown, "signin.error")
    }
}
