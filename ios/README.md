# DiveTen iOS

## What is here

- `DiveTen.xcodeproj`: the iPhone and iPad app. It signs in through Cloudflare Access and shows five
  tabs in the web app's order: Compétitions, Calendrier, Athlètes, Clubs, Réglages. For now the list
  tabs show plain lists; the screens come in `diveten-ios-screens`.
- `DiveTen/`: the app's Swift files. `DiveTenUITests/`: the UI tests.
- `Config/`: the build settings. `Base.xcconfig` is the app's, `UITests.xcconfig` the UI tests', and
  `Local.example.xcconfig` the template for your own signing settings.
- `DiveTenKit/`: the Swift package the app builds on:
  - models for the `/api/v1` replies;
  - `APIClient`, which sends the Access token header and turns failures into plain French and English
    sentences;
  - the web's list rules (search, sorts, sex filter, calendar order);
  - `FollowList`, the divers a family follows;
  - `OfflineStore`, the last good replies on disk.

## Open and run

Open `ios/DiveTen.xcodeproj` in Xcode 27 or later and run the `DiveTen` scheme on a simulator.
`Config/Base.xcconfig` sets iOS 26 or later, iPhone and iPad, Swift 6, the bundle id
`io.github.example.diveten` and no team. To run on your own device, copy
`Config/Local.example.xcconfig` to `Config/Local.xcconfig`, which git ignores, and set
`DEVELOPMENT_TEAM` and `DIVETEN_BUNDLE_ID_PREFIX`.

The app follows the device's language: English when the device prefers English, French otherwise.
Réglages can set French or English instead.

## Sign-in

At first launch the app shows the Cloudflare Access login page in a sheet. Type your email, then the
code Access sends you; the passkey button may not work inside the app. The page then lands on
`/api/v1/info`. The app reads the `CF_Authorization` cookie, keeps its value in the Keychain, and sends
it as the `cf-access-token` header on every request. There is no service token in the app.

When Access wants a new login (the session ended), the sheet comes back. Réglages shows the signed-in
email; Sign out deletes the token and the web view's cookies.

## Test

From the repo root:

```sh
swift test --package-path ios/DiveTenKit
xcodebuild build -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO
```

These need Xcode 27 (Swift 6.2 or later) on macOS 26 or later. CI runs both in
`.github/workflows/ios.yml` when `ios/`, `api/` or that file changes.

The UI tests run only on a Mac. Make the two simulators once, then run the tests on each:

```sh
xcrun simctl create diveten-iPhone "iPhone 17"
xcrun simctl create diveten-iPad "iPad Pro 11-inch (M5)"
xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPhone'
xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPad'
```

Debug builds read two launch arguments:

- `-ui-testing`: the app answers from the JSON files in `api/v1/fixtures/` (the folder comes in the
  environment variable `DIVETEN_FIXTURES`), skips sign-in, and starts with no saved settings;
- `-ui-testing-signed-out`: every request also gets a 401, so the sign-in sheet shows.

The UI tests launch the app with `-AppleLanguages (fr)`, so it starts in French. On iPad they find
the tabs by their accessibility identifiers (`tab.meets` and so on). On iPhone, iOS 26 and later
leave the tab bar's buttons without identifiers, so the tests find the tabs by position and check
their labels in order.

## Contract

The replies are the JSON files in `api/v1/fixtures/`, described in `api/v1/README.md`.
`ContractTests` fails when a fixture has no model or a model has no fixture.
