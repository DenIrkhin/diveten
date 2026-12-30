# DiveTen iOS

## What is here

- `DiveTen.xcodeproj`: the iPhone and iPad app. It signs in through Cloudflare Access and shows the
  web app's screens, in French and English: four tabs (Compétitions, Calendrier, Athlètes, Clubs) and
  Rechercher, in the tab bar at the bottom on iPhone and in a sidebar at the left on iPad (iPadOS's
  sidebar button folds it into a bar at the top; in portrait the sidebar opens over the list at
  launch, and a tap beside it closes it into that bar), and Réglages behind the gear at the top
  right of each tab.
- `DiveTen/`: the app's Swift files, `Localizable.xcstrings`, its words in French and English, and
  `InfoPlist.xcstrings`, the reason iOS gives for adding a picture to Photos, in both.
  `DiveTenUITests/`: the UI tests and the screenshot tour.
- `DiveTenWidget/`: the home-screen widget extension, built into the app.
- `Config/`: the build settings. `Base.xcconfig` is the app's, with the version and build number;
  `Widget.xcconfig` is the widget's and `UITests.xcconfig` the UI tests', both on top of it, and
  `Local.example.xcconfig` is the template for your own signing settings.
- `DiveTenKit/`: the Swift package the app builds on:
  - models for the `/api/v1` replies;
  - `APIClient`, which sends the Access token header and turns failures into plain French and English
    sentences;
  - the web's list rules (search, sorts, meets level filter, sex filter, calendar order);
  - the web's page rules (event names, boards, the judges' scores that do not count, dates, calendar
    links);
  - `DiveNames`, the plain name of each dive code in French and English ("Avant 1½ saut
    périlleux, carpé" for `103B`), from `dive-names.json`, World Aquatics' tables of degrees of
    difficulty; the website reads the same file (`worker/dive-names.ts`), so a change to it changes
    both;
  - `FollowList`, the divers or the clubs a family follows;
  - `OfflineStore`, the last good replies on disk;
  - `Keychain`, the Access token and what the widget reads;
  - `ResultLink`, the address a widget tap opens.
- `scripts/`: `make-app-icon.swift` draws the app icon, and `check-archive.sh` checks an archived
  app before it can go to App Store Connect.
- `AppStore/listing.md`: the first draft of the App Store listing texts, in French and English, and
  the notes for App Review; the live texts are in App Store Connect.

## Screens

Each screen shows what its web page shows, in the same order and with the same rules
(`worker/app/render.ts`). The one exception is a dive not performed: the app shows "Non exécuté"
in place of the judges' scores and 0.00 points, where the web page shows the judges' 0.0 scores
and "Non exécuté" as the points.

- **Compétitions:** the meets, with level chips (Toutes, Régional, Provincial, National,
  International; a meet with no level shows only under Toutes) and a sort menu (dates, name, events,
  athletes; undated meets last). A meet with a level shows it as a tag after its name. Sorted by
  dates, the list has a heading per start month and "Date inconnue" last. A meet shows "dates · pool,
  city", its events by board, a sex filter (Toutes, then Filles, Garçons or Mixte for each sex its
  events have; hidden when they have only one) and the original booklet. An event shows the
  ranking: rank, divers, club and total, with `V` for a visitor and `HC` for an exhibition entry,
  and a line under it that spells out the tags it shows. An event whose entries the booklet prints only
  in the final standings shows the booklet's note, and such a row opens the diver's page instead of
  the dives. An entry shows each dive's code with its plain name under it ("Avant 1½ saut
  périlleux, carpé" for `103B`; a code World Aquatics' tables lack, such as a high dive, shows
  alone), DD, judges' scores (the ones that do not count struck through), penalty, points, running
  total and rank after it; an entry with no dives shows the same note. The share button at the top
  right of an entry, or a long press on a ranking's row, shares the result as a picture (name, event,
  points, final rank, meet), drawn on the device. "Save Image" in the share sheet keeps it in Photos.
- **Calendrier:** the season's meets from Plongeon Québec, as a list or a month grid (Liste / Mois;
  the choice stays on the device), with a sort menu
  (dates, name, level). The list shows upcoming meets first with undated ones after them, then past
  ones. The month grid starts weeks on Sunday, marks every day of each meet with its section's shape
  and colour (disc for Provincial, triangle for Régional, hollow square for Autre; a line under the
  grid says so), and lists a tapped day's meets, then the undated ones, under it. Links open in
  Safari. A dated meet, here and on its meet page, has "Ajouter au calendrier": it opens the
  system's event editor with the meet as an all-day event, so the app asks for no calendar
  permission.
- **Athlètes:** the followed divers, each with the first result of their newest meet, or a line that
  says how to follow one. A diver's page shows the clubs, a Records personnels row and the results
  Par compétition or Par tremplin; a result printed only in the final standings opens its event.
  Records personnels shows, for all time or one year and by board, the best total of each event and
  age group on the same number of dives, then the best score of each dive; a result that holds a
  best total says so. A Comparer row picks a second diver by name and shows both side by side:
  personal bests and season bests on the same event and number of dives, medals by board, and the
  meets both dived in; a tapped value opens the result. The star at the top right follows or
  unfollows the diver: VoiceOver reads a switch named Suivre and the diver's name in both states,
  on once followed.
  Athlètes, a followed diver, then the first result: three taps to a diver's newest result.
  Followed clubs are listed under the followed divers.
- **Clubs:** the clubs, with a sort menu (code, name, athletes, meets). A club shows
  its athletes with their latest meet, and its meets. The star at the top right follows or unfollows
  the club.
- **Rechercher:** on iPhone the round magnifier at the right end of the tab bar; one tap opens the
  field at the bottom of the screen, right above the keyboard. On iPad it is a row of the sidebar,
  and the magnifier at the top right of its page opens the field. Typing shows the athletes (the name search: 2
  letters or more, 50 names at most; each name with its club, as on the web), then the meets (name or
  pool), clubs (code or name) and calendar meets (title, place, Sportity code) that match, each section
  with its first 5 and "Tout voir (n)" for all. Offline, the name search reads the diver list kept on the
  device, under the line "Recherche hors ligne, liste du …"; with no list yet it says to open Athlètes
  once while online. An empty field shows the followed divers and the 2-letter hint; when nothing
  matches, "Aucun résultat".
- **Réglages:** in a sheet from the gear at the top right of each tab: the language, the province
  (Quebec by default; shown only when `/api/v1/info` offers this account more than one, and the last
  choice is kept), the signed-in email with Sign out, the followed divers with Unfollow, the offline
  note, the data sources, the privacy note, the support link and Rate DiveTen (Évaluer DiveTen),
  which opens the App Store's page to write a review.

Follows stay on the device (`UserDefaults`, 30 divers and 30 clubs at most, newest first). Followed
clubs are picked on the device out of the club list, so no request names them. When the server says a
followed diver was merged into another, the app follows the kept diver instead.

## Widget

"Dernier résultat" / "Latest result", small or medium, shows one diver's newest result: the name, the
event, the meet, its date, the rank and the points. Edit Widget picks the diver, from the followed
divers or by name; with none picked it shows the diver followed last. A tap opens the dives in the
app (the event, for a result printed only in the final standings), in a sheet over the tabs. The
widget speaks the app's language; the widget gallery and Edit Widget follow the device's.

It needs no app group. The app keeps the Access token and the widget's settings (followed ids,
language, province for Edit Widget's name search) in the Keychain, in its own access group, which the widget's
`Config/DiveTenWidget.entitlements` lists; the widget only reads them, then calls
`GET /api/v1/athletes/latest` itself. Signed out, it says to open DiveTen and deletes the replies it
kept; offline, it shows its last one. It asks again after 6 hours, and the app reloads it on a
sign-in, a sign-out or a change of follows or language. With the sample data it stays signed out.

The app asks for an App Store rating with Apple's prompt, 2 seconds after the moment that asks: a
follow once the app has been opened on 2 different days, or the first open on the 3rd day of use
(`ReviewPrompt`; the days and the version it asked in stay in `UserDefaults`). It never asks on the
first day, within 5 minutes of a sign-in, on the welcome page or with the sample data, and asks at
most once per app version. Apple shows the prompt at most 3 times a year, and never in TestFlight
builds. Rate DiveTen in Réglages never shows the prompt.

The app keeps the newest 200 replies it reads (`OfflineStore`, in the app's caches). With no network,
a screen shows its kept reply under the line "Affiché hors ligne, mis à jour le …"; a screen never
opened shows the error with Réessayer right under the sentence. Athlètes also keeps the diver list
(`GET /api/v1/athletes/index`, `DiverIndexStore`, `diver-index.json` in the app's caches, apart from
the 200 replies). It is downloaded when Athlètes or Rechercher opens and the device's copy is missing
or over 24 hours old by the device's clock. Name search reads it offline, and no search reply is kept.
Sign out deletes the kept replies and the diver list.

## Languages

The app follows the device's language: English when the device prefers English, French otherwise.
Réglages can set French or English instead.

The words are in `DiveTen/Localizable.xcstrings`, with the web's wording (`worker/i18n.ts`) where the
web says the same thing. `AppText` reads them from the chosen language's folder in the app, so the
choice in Réglages wins over the device's language. To add a word, add a case to `Word` in
`DiveTen/AppText.swift` and its French and English values to the catalog. A UI test run stops at
launch when a word is missing in either language.

## Open and run

Open `ios/DiveTen.xcodeproj` in Xcode 27 or later and run the `DiveTen` scheme on a simulator.
`Config/Base.xcconfig` sets iOS 26 or later, iPhone and iPad, Swift 6, the bundle id
`click.i-den.diveten` (the App Store app's, fixed since its first upload), no team, the version
(`MARKETING_VERSION`, always MAJOR.MINOR.PATCH) and the build number
(`CURRENT_PROJECT_VERSION = 1`). To run on your own
device, copy `Config/Local.example.xcconfig` to `Config/Local.xcconfig`, which git ignores, and set
`DEVELOPMENT_TEAM`.

## Logs

The app and the widget write what fails to the device's system log, under the subsystem
`com.diveten`, one category for each area: `network`, `decoding`, `sign-in`, `storage`,
`lifecycle` (launch with its version, phases) and `search` (Debug builds). Nothing is sent
anywhere. In Console, pick the device and search `subsystem:com.diveten`; for a simulator:

```bash
xcrun simctl spawn booted log show --last 10m --predicate 'subsystem == "com.diveten"'
```

An entry holds route templates, statuses, error codes and field names, never a value, id, name or
URL; keep it so (`DiveTenKit/Sources/DiveTenKit/Log.swift`).

## Sign-in

With no token (at first launch, after Sign out, and after leaving the sample data) the app shows a
welcome page in place of the tabs. One tap on "Se connecter" opens the Cloudflare Access login in
Safari's login sheet (`ASWebAuthenticationSession`, ephemeral: it shares no cookies with Safari, so
iOS shows no "use diveten.com to sign in" prompt), then Access offers a passkey or an emailed code.
A passkey cannot
work in a web view inside the app, because its relying party, the Access team domain on
`cloudflareaccess.com`, cannot name the app. The sheet opens the Worker's
`/api/v1/app-sign-in/start` with a `state` and a PKCE challenge. Once Access lets it through, the
Worker redirects to the fixed HTTPS callback `https://diveten.com/api/v1/app-sign-in/callback`, a
universal link (the associated domains `applinks` and `webcredentials` for `diveten.com` in
`Config/DiveTen.entitlements`) that only DiveTen can claim, with a one-time code and the `state` in
the URL fragment. The app checks the state, trades the code and its verifier at
`/api/v1/app-sign-in/exchange` for the Access token (`api/v1/README.md`, App sign-in), keeps the
token in the Keychain, and sends it as the `cf-access-token` header on every request. There is no
service token in the app, and the app registers no custom URL scheme.

The App ID needs the Associated Domains capability and a refreshed provisioning profile before a
signed build can claim the link. Before anyone installs the build, the team checks Apple's cached
copy of the association file, `https://app-site-association.cdn-apple.com/a/v1/diveten.com`: a
device that installs too early can keep the failed association for about a week.

When Access refuses the token (the session ended), the app forgets it and the welcome page comes
back; the kept replies, the diver list and the follows stay. Réglages shows the signed-in
email. Sign out deletes the token, the kept replies and the diver list. The login sheet is ephemeral, so no Access
cookie stays in Safari and every sign-in asks for a passkey or an emailed code again; sign-out needs no logout call.
From version 1.0.4 the login sheet is private and shares no cookies with Safari. Versions before 1.0.4 leave a Cloudflare Access cookie in Safari until Access expires it. The followed divers stay on the device and show again
after the next sign-in, as do the followed clubs.

## Test

From the repo root:

```sh
swift test --package-path ios/DiveTenKit
xcodebuild build -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO
xcodebuild archive -project ios/DiveTen.xcodeproj -scheme DiveTen -configuration Release -destination 'generic/platform=iOS' -archivePath /tmp/DiveTen.xcarchive CODE_SIGNING_ALLOWED=NO CURRENT_PROJECT_VERSION=1
bash ios/scripts/check-archive.sh /tmp/DiveTen.xcarchive 1
```

These need Xcode 27 (Swift 6.2 or later) on macOS 26 or later. CI runs all four in
`.github/workflows/ios.yml` on a pull request that changes `ios/`, `api/` or that file, and on a
push to `main` that changes `ios/` (not its Markdown) or `api/`. A Renovate pull request (a
`renovate/` branch) skips them, even when it changes that file; an ordinary pull request that
changes the file still gets them. The push and TestFlight upload paths are unchanged. Its archive
takes the workflow's run number as the build number.

The `test` job runs in a throwaway macOS VM on the Mac mini Mixik and the TestFlight job on formik. The TestFlight job waits up to 45 minutes for formik's shared Swift build lock, which local builds and chats on formik also take. If the wait expires, the job fails and the log names the holder or says `unknown`. While it waits, formik's runner is busy and the other iOS jobs for it queue behind it. The `test` job takes no lock. `ci`, `biome`, deploys and pull request reviews run in `formik-diveten` pods and do not wait.

The UI tests run only on a Mac. Make the two simulators once, then run the tests on each:

```sh
xcrun simctl create diveten-iPhone "iPhone 17"
xcrun simctl create diveten-iPad "iPad Pro 11-inch (M5)"
xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPhone'
xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPad'
```

Debug builds read these launch arguments and environment variables:

- `-ui-testing`: the app answers from the JSON files in `api/v1/fixtures/` (the folder comes in the
  environment variable `DIVETEN_FIXTURES`), whatever meet, event, diver or club is asked. It skips
  sign-in, starts with no saved settings, no kept replies and no diver list, and stops when `Localizable.xcstrings`
  lacks a word;
- `-ui-testing-open`: the app starts with no token and `/api/v1/info` names nobody, as the open
  site does: the tabs show with no welcome page;
- `-ui-testing-signed-out`: every request also gets a 401, so the app forgets its token and the
  welcome page shows;
- `-ui-testing-signin-callback`, `-ui-testing-signin-cancel`, `-ui-testing-signin-rejected`: the app
  starts with no token on the welcome page, and a stand-in for the browser session answers
  "Se connecter" with a fixed HTTPS callback (a cancel, or a callback whose code the exchange
  refuses). The test transport exchanges the fixed code for a fake token and answers
  `/api/v1/info` as `viewer@example.test` only for that token; every other request gets a 401. The
  callback parser, the exchange request and the token flow are the production code. These runs
  never open the real site;
- `-ui-testing-token-expired`, with one of those three: the app starts with a token the test
  network refuses, so the first request gets a 401 and the welcome page comes back, as when Access
  ends a session;
- `-ui-testing-offline`: every request fails as with no network, so the screens show the replies the
  run before kept, and name search reads the diver list it saved;
- `-ui-testing-widget`: the home-screen widget reads the same fixtures, for the diver in
  `DIVETEN_FOLLOWS`. The app saves the folder's path in the Keychain in place of its token, so the
  next ordinary run on that simulator starts signed out;
- every `-ui-testing` run keeps what the app asked VoiceOver to say in the invisible text
  `announcements` ("announced: 4 résultats"), read by `AnnouncementTests`;
- `DIVETEN_TODAY` (`YYYY-MM-DD`): the calendar's today, so its order does not change with the date;
- `DIVETEN_FOLLOWS`: diver ids, comma-separated, that the app follows at launch;
- `DIVETEN_REVIEW_DAYS`: days of use before this launch (`YYYY-MM-DD`, comma-separated), for the
  rating prompt;
- `-ui-testing-review-prompt`: the run shows Apple's rating prompt; other `-ui-testing` runs only
  count it. The gear's accessibility value reads `review_asks=<n> review_prompts=<n>`, and Rate
  DiveTen's `opened_url=<url>` once tapped (a `-ui-testing` run opens nothing).

The UI tests launch the app with `-AppleLanguages (fr)`, or `(en)` for the English test, so it starts
in that language. On iPad they find each tab in the sidebar by its accessibility identifier
(`tab.meets` and so on), or by its French or English name where the sidebar row has none;
`SidebarTests` checks the sidebar in landscape and saves its screenshots. In portrait the tests close
the sidebar iPadOS shows over the list before their first tap. On iPhone, iOS 26 and
later leave the tab bar's buttons without identifiers, so the tests find the tabs
by position and Rechercher by its label, and check the labels in order. SwiftUI's search field has no
identifier either; the tests use the app's only search field. Lists, rows, filters, the gear, the follow
button and the error view carry identifiers: `meets.row`, `meet.filter`, `settings.open`,
`athlete.follow`, `load.error` and so on.

`ScreenshotTour` saves a screenshot of every screen, in French then English, into the result bundle.
It runs only when asked, on one simulator at a time; then export the screenshots:

```sh
TEST_RUNNER_DIVETEN_SCREENSHOTS=1 xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPhone' -only-testing:DiveTenUITests/ScreenshotTour -resultBundlePath /tmp/diveten-tour.xcresult
xcrun xcresulttool export attachments --path /tmp/diveten-tour.xcresult --output-path /tmp/diveten-tour
```

`NewScreensTests.testWidget` adds the widget to the home screen from the widget gallery, saves
screenshots of it and taps it. It runs only when asked, on a simulator with no DiveTen widget yet:

```sh
TEST_RUNNER_DIVETEN_WIDGET=1 xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPhone' -only-testing:DiveTenUITests/NewScreensTests/testWidget -resultBundlePath /tmp/diveten-widget.xcresult
```

`RatingTests.testPromptScreenshot` follows a diver on a second day of use with Apple's prompt on and
saves the whole screen. It runs only when asked, on one simulator at a time:

```sh
TEST_RUNNER_DIVETEN_REVIEW_PROMPT=1 xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPhone' -only-testing:DiveTenUITests/RatingTests/testPromptScreenshot -resultBundlePath /tmp/diveten-review-prompt.xcresult
```

`LiveLoginProof` opens the real Cloudflare Access login once: one tap on "Sign in" on the welcome
page, a screenshot of Safari's login sheet, then its Cancel and a screenshot of the welcome page.
It types nothing, so nobody signs in. It runs only when asked, on a simulator whose keychain holds
no DiveTen token (`xcrun simctl keychain <udid> reset`):

```sh
TEST_RUNNER_DIVETEN_LIVE_LOGIN=1 xcodebuild test -project ios/DiveTen.xcodeproj -scheme DiveTen -destination 'platform=iOS Simulator,name=diveten-iPhone' -only-testing:DiveTenUITests/LiveLoginProof -resultBundlePath /tmp/diveten-live-login.xcresult
```

## Contract

The replies are the JSON files in `api/v1/fixtures/`, described in `api/v1/README.md`.
`ContractTests` fails when a fixture has no model or a model has no fixture.

## App Store

- **Icon.** `DiveTen/Assets.xcassets/AppIcon.appiconset/AppIcon.png` is the web's mark (a white "10"
  on pool blue, `web/public/favicon.svg`) at 1024 × 1024, with no transparency and square corners.
  `swift ios/scripts/make-app-icon.swift <out.png>` draws it again, with no font.
- **Export answer.** `Base.xcconfig` sets `ITSAppUsesNonExemptEncryption` to `NO`: the app uses only
  HTTPS (through `URLSession` and Safari's login sheet) and SHA-256 for the kept replies' file
  names.
- **Privacy manifest.** `DiveTen/PrivacyInfo.xcprivacy`:
  - no tracking;
  - the email address, linked to the person, for the app's own use (sign-in, Réglages);
  - `UserDefaults` (reason `CA92.1`), and the kept replies' and the diver list's file dates (reason `C617.1`).

  `DiveTenWidget/PrivacyInfo.xcprivacy` declares the widget's kept replies' file dates (`C617.1`).
- **Archive check.** `scripts/check-archive.sh` fails when the archived app has another bundle id
  than `click.i-den.diveten`, a wrong build or version number, or lacks the export answer, the Photos
  text, the icon or the privacy manifest. It also fails when the app registers a custom URL scheme
  (`CFBundleURLTypes`), when `Config/DiveTen.entitlements` does not list exactly the two associated
  domains, or when the app holds UI-test code. It fails too when the widget extension is missing, has
  another bundle id or version, lacks its privacy manifest, or
  `Config/DiveTenWidget.entitlements` lists anything but the app's Keychain access group.
- **Listing.** The listing went out with 1.0.0 (build 37), released on 2026-11-19 (UTC); 1.0.1
  (build 39) has been on the App Store in Canada since 2026-11-20. `AppStore/listing.md` is the
  first draft of its texts; the live texts are in App Store Connect. An update reuses the previous
  version's listing, screenshots and review notes. App Review opens the app with "Explorer avec des
  données d'exemple" (bundled sample data, no sign-in); the review notes are in
  `AppStore/listing.md`, "Notes for App Review". A submission and its release go ahead once the
  team agrees, and run through the team's App Store Connect script,
  `omp-mobile-settings/asc/asc.ts` in the `501agent-config` repository (outside this repo);
  `bun asc.ts` with no command lists its commands.

## TestFlight

After the tests pass, the `testflight` job in `.github/workflows/ios.yml` uploads a build, but only
when the repository variable `DIVETEN_HOLD_TESTFLIGHT` is exactly `0`. Otherwise the
`testflight-held` job runs instead and says in a notice that the upload is held: the checks still
run and pass, and nothing is signed or uploaded. When it runs, it is on every push to `main` that
changes `ios/` (Markdown aside) or `api/`.
- It archives the app unsigned, as the `test` job does, and checks the archive with
  `scripts/check-archive.sh`. The runner keeps no signing identity or profile, so the job then
  signs the widget and the app ad hoc with their entitlements: that gives the export the associated
  domains and the widget's Keychain access group to sign with.
- `xcodebuild -exportArchive` with `Config/ExportOptionsExport.plist` (destination `export`) then
  writes the signed `.ipa` without uploading it.
- `scripts/check-signed-app.sh` checks that `.ipa`: the entitlements are exactly the two associated
  domains, the signed application identifier matches the one in the association file, the
  Info.plist has no custom URL scheme, and the widget is signed as `click.i-den.diveten.widget` with
  the app's Keychain access group. A failure stops the job before any upload.
- `xcrun altool` then uploads that same `.ipa` to App Store Connect. `altool` is deprecated by
  Apple; if a later Xcode drops it, the held run fails red and a workflow-only change fixes it.
- `Config/ExportOptions.plist` (destination `upload`) is kept for a manual one-step export.
- Signing is automatic. With the App Store Connect API key, Xcode uses an Apple-managed (cloud)
  distribution certificate and makes the App Store profile itself, so no certificate or profile is
  stored anywhere. The App ID needs the Associated Domains capability and a refreshed provisioning
  profile before a signed build can claim the link. The widget's App ID,
  `click.i-den.diveten.widget`, needs no capability: `-allowProvisioningUpdates` lets the export
  register it and make its profile with the key, so nobody signs in at Apple.
- The build number is the `ios` run number, so it rises with every upload. The version is
  `MARKETING_VERSION` in `Config/Base.xcconfig`, written MAJOR.MINOR.PATCH;
  `scripts/check-archive.sh` fails an archive whose version differs from it or has another form.
  The version record in App Store Connect must carry the same string. App Store Connect refuses new
  builds for a version already released, so the first change after a release raises PATCH first
  (1.0.1 to 1.0.2 in PR #88). A change made while a version is in App Review also goes to the next
  PATCH, so its builds never join the reviewed version's (1.0.2 to 1.0.3 for the diveten.com
  change). This change, the HTTPS sign-in callback, raises `MARKETING_VERSION` to 1.0.4. Once it is
  on `main`, no 1.0.2 build comes from it: if App Review rejects 1.0.2, the fix ships on the 1.0.4
  version record, for the team to agree.
  1.0.4 has been on the App Store since Nov 29, 2026, so the one-tap sign-in raises
  `MARKETING_VERSION` to 1.0.5. The App Store update with the widget, the club page, follow a club,
  add to calendar, share as a picture, personal bests, progress, season ranking and compare is
  version 1.1.0. 1.1.0 is approved, so the province choice raises `MARKETING_VERSION` to 1.1.1.

The TestFlight job runs on formik and uses formik's shared Swift build lock, which local Swift builds on formik also take; the `test` job runs in a throwaway VM and takes no lock. Swift and Xcode build commands run at background priority. The TestFlight job releases the lock at the end, even on failure. It removes a lock left by an earlier run of this repository once GitHub's API says that run has finished and the lock is over 90 minutes old; it asks with `curl` and `jq`, which formik has in `/usr/bin`. A person must remove a stuck lock left by a chat or another repository.

The job reads three repository secrets, which the owner sets:

- `APP_STORE_CONNECT_KEY_ID`: the key's id;
- `APP_STORE_CONNECT_ISSUER_ID`: the team's issuer id;
- `APP_STORE_CONNECT_KEY_P8`: the contents of the key's `.p8` file.

The key has the Admin role, because a lower role cannot get an Apple-managed certificate. The job
writes the key to a file for the run only and deletes it at the end. When a secret is missing, the
first step fails and names it.

Internal testers, the people on the App Store Connect team in the internal group with automatic
distribution, get every build: it shows in the TestFlight app on their iPhone or iPad once Apple has
processed it, usually within half an hour. The external group "Testeurs externes" gets a build only
after the team adds it to the group and Apple's beta review approves it; Apple refuses beta review
for a version already on the App Store.

To upload again without a code change, or after a change to the workflow alone, the owner opens
Actions, then `ios`, then Run workflow on `main`. Pull requests never upload.

The app has `Config/DiveTen.entitlements` (the associated domains `applinks:diveten.com` and
`webcredentials:diveten.com`). The export keeps its entitlements because the archive is signed;
`scripts/check-signed-app.sh` proves it on the exported `.ipa`.
