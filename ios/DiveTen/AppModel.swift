import Accessibility
import AuthenticationServices
import DiveTenKit
import Foundation
import Observation
import SwiftUI
import WidgetKit
import os

/// One reply's state on a screen: loading, the reply (with when it was saved, when it came from
/// the device), or the error.
enum Fetch<Value: Sendable> {
    case loading
    case loaded(Value, SavedCopy?)
    case failed(APIError)
}

#if DEBUG
/// What the UI tests' stand-in for the browser session returns (`AppModel.uiTestSignIn`).
enum UITestSignInOutcome {
    case callback(URL)
    case canceled
}
#endif

/// What the whole app shares: the Access token, the API client built on it with the offline store,
/// the followed divers and clubs, the signed-in reply, the sign-in state, sample-data mode, and when to ask for a rating.
@Observable
final class AppModel {
    /// The App Store's page to write a review of DiveTen, for Réglages' "Rate DiveTen".
    static let reviewPageURL = URL(string: "https://apps.apple.com/app/id6835265959?action=write-review")!
    private static let followsKey = "follows"
    private static let clubFollowsKey = "followedClubs"
    private static let reviewPromptKey = "reviewPrompt"
    private static let provinceKey = "province"
    private static let openKey = "openAccess"
    private static let offeredProvincesKey = "offeredProvinces"
    /// This build's version (`MARKETING_VERSION`): the rating prompt asks at most once per version.
    private static let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    /// Sample-data mode's token: it stays in memory, and the sample transport never reads it.
    private static let sampleToken = "sample-data"
    /// Sample-data mode's network: from the copies bundled in the app (`ios/DiveTen/SampleData/`),
    /// the app's own file for a meet, athlete or club page or for the followed divers' latest
    /// results, else the route's file (`SampleData.transport`).
    private static let sampleTransport = SampleData.transport { name in
        guard let url = Bundle.main.url(forResource: name, withExtension: nil) else {
            throw URLError(.fileDoesNotExist)
        }
        return try Data(contentsOf: url)
    }

    /// `-ui-testing` (Debug builds only): replies come from `api/v1/fixtures/`, the token stays
    /// in memory: the Keychain is never touched.
    let isUITesting: Bool
    #if DEBUG
    /// `-ui-testing-signin-*` (Debug builds only): what the browser session returns, given the attempt's
    /// `state`. nil outside those runs.
    var uiTestSignIn: ((String) -> UITestSignInOutcome)? = nil
    nonisolated static let uiTestSignInCode = "ui-test-sign-in-code"
    nonisolated static let uiTestRejectedCode = "ui-test-rejected-code"
    nonisolated static let uiTestExchangedToken = "ui-test-exchanged-token"
    private static func uiTestCallback(code: String, state: String) -> URL {
        URL(string: "https://\(Site.host)/api/v1/app-sign-in/callback#code=\(code)&state=\(state)")!
    }
    /// What the sign-in UI tests observe: every request the test network got, whether the run
    /// started without a token, and the `-AppleLanguages` argument it launched with.
    let uiTestRequestLog = UITestRequestLog()
    private(set) var uiTestStartedWithoutToken = false
    private(set) var uiTestAppleLanguages = ""
    /// Token presence only, never a token value.
    var uiTestSignInProof: String {
        let initial = uiTestStartedWithoutToken ? "none" : "present"
        let current = token == nil ? "none" : "present"
        return "initial_token=\(initial) current_token=\(current) apple_languages=\(uiTestAppleLanguages) \(uiTestRequestLog.summary)"
    }
    /// `-ui-testing-review-prompt`: this run shows Apple's rating prompt; other `-ui-testing` runs only
    /// count that `RootView` reached it.
    private(set) var uiTestShowsReviewPrompt = false
    /// `-ui-testing-widget`: the fixtures folder the home-screen widget reads in this run
    /// (`Keychain.widgetFixturesPrefix`); nil in other runs, which leave the widget and the Keychain alone.
    private var uiTestWidgetFixtures: String? = nil
    /// How many times `RootView` reached Apple's rating prompt in this run.
    var uiTestReviewPrompts = 0
    /// The URL Réglages' "Rate DiveTen" would open; a `-ui-testing` run opens nothing.
    var uiTestOpenedURL: String? = nil
    /// What the app asked VoiceOver to say in this run (`announce`), read by the UI tests.
    private(set) var uiTestAnnouncements: [String] = []
    /// The rating prompt's counts, read by the UI tests on the gear.
    var uiTestReviewProof: String {
        "review_asks=\(reviewAsks) review_prompts=\(uiTestReviewPrompts)"
    }
    /// The URL "Rate DiveTen" would open, read by the UI tests on that row.
    var uiTestOpenedURLProof: String {
        "opened_url=\(uiTestOpenedURL ?? "none")"
    }
    #endif
    private let transport: any HTTPTransport
    /// The last good replies, in the app's caches: device backups leave them out.
    private let store: OfflineStore
    /// The UI tests' today (`DIVETEN_TODAY`); `nil` means today in Toronto.
    private let fixedToday: String?
    private(set) var token: String? = nil
    private(set) var info: Info? = nil
    /// The site answers without a sign-in: the last `/api/v1/info` reply named nobody. Kept in
    /// `UserDefaults`, so a launch offline opens on the tabs; Access's refusal of any request ends it.
    private(set) var isOpen = false
    /// The tabs show with a token, or without one while the site is open; else the welcome page.
    var showsTabs: Bool { token != nil || isOpen }
    /// The province last chosen in Réglages, kept in `UserDefaults`.
    private var chosenProvince: Province
    /// The provinces the signed-in account may pick, from the last `/api/v1/info` reply: kept in
    /// `UserDefaults`, so a launch offline, or before that reply, opens on the chosen province.
    private var offeredProvinces: [Province]
    /// The divers followed on this device, kept in `UserDefaults`.
    private(set) var follows: FollowList
    /// The clubs followed on this device, kept in `UserDefaults` beside the divers.
    private(set) var clubFollows: FollowList
    /// When to ask for an App Store rating (`ReviewPrompt`): the days of use and the version it last
    /// asked in, kept in `UserDefaults`.
    private var reviewPrompt: ReviewPrompt
    /// One more each time the app asks for a rating; `RootView` then shows Apple's prompt.
    private(set) var reviewAsks = 0
    /// When this run's last sign-in finished: no rating prompt within `ReviewPrompt.quietAfterSignIn`.
    private var signedInAt: Date? = nil
    /// The newest result of each followed diver, for Athlètes, Rechercher and Réglages.
    private(set) var followed: Fetch<LatestResultsReply> = .loading
    /// The club list, for the followed clubs' rows in Athlètes, Rechercher and Réglages. The request
    /// names no club: which ones are followed stays on the device.
    private(set) var clubList: Fetch<ClubsReply> = .loading
    /// True while `signIn(with:)` runs: every "Sign in" button is disabled.
    private(set) var isSigningIn = false
    /// The last sign-in failed for a reason other than the person closing Safari's sheet: the
    /// welcome page shows `signInFailed`.
    private(set) var signInFailed = false
    /// Sample-data mode, from the welcome page's "Explorer avec des données d'exemple": every reply
    /// comes from the sample files bundled in the app. The device keeps nothing from it: no token
    /// in the Keychain, no saved reply, no follow. A relaunch starts without it.
    private(set) var isSampleMode = false

    init(
        arguments: [String] = ProcessInfo.processInfo.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        let folder = URL.cachesDirectory.appending(path: "offline-replies")
        store = OfflineStore(folder: folder)
        chosenProvince = UserDefaults.standard.string(forKey: Self.provinceKey).flatMap(Province.init(rawValue:)) ?? .qc
        offeredProvinces = Province.offered(UserDefaults.standard.stringArray(forKey: Self.offeredProvincesKey))
        follows = Self.savedFollows(Self.followsKey)
        clubFollows = Self.savedFollows(Self.clubFollowsKey)
        reviewPrompt = Self.savedReviewPrompt()
        #if DEBUG
        if arguments.contains("-ui-testing") {
            assert(AppText.missingWords().isEmpty, "Localizable.xcstrings lacks \(AppText.missingWords())")
            let offline = arguments.contains("-ui-testing-offline")
            // An online run starts with no saved replies and no diver list; an offline run reads the run before's.
            if !offline {
                try? FileManager.default.removeItem(at: folder)
                Self.removeDiverIndexes()
            }
            isUITesting = true
            let open = arguments.contains("-ui-testing-open")
            let signInRequested = ["-ui-testing-signin-callback", "-ui-testing-signin-cancel", "-ui-testing-signin-rejected"]
                .contains(where: arguments.contains)
            if let flag = arguments.firstIndex(of: "-AppleLanguages"), arguments.indices.contains(flag + 1) {
                uiTestAppleLanguages = arguments[flag + 1]
            }
            transport = UITestTransport.make(
                fixtures: environment["DIVETEN_FIXTURES"] ?? "",
                signedOut: arguments.contains("-ui-testing-signed-out"),
                offline: offline,
                signIn: signInRequested,
                open: open,
                requestLog: uiTestRequestLog)
            fixedToday = environment["DIVETEN_TODAY"]
            if arguments.contains("-ui-testing-widget") { uiTestWidgetFixtures = environment["DIVETEN_FIXTURES"] }
            if let ids = environment["DIVETEN_FOLLOWS"] {
                follows = FollowList(ids: ids.split(separator: ",").map(String.init))
            }
            if let days = environment["DIVETEN_REVIEW_DAYS"] {
                reviewPrompt = ReviewPrompt(days: days.split(separator: ",").map(String.init))
            }
            uiTestShowsReviewPrompt = arguments.contains("-ui-testing-review-prompt")
            // The seam stands in for the browser session only: the callback parser, the exchange
            // request and the token flow are the production code.
            if arguments.contains("-ui-testing-signin-callback") {
                uiTestSignIn = { .callback(Self.uiTestCallback(code: Self.uiTestSignInCode, state: $0)) }
            } else if arguments.contains("-ui-testing-signin-rejected") {
                uiTestSignIn = { .callback(Self.uiTestCallback(code: Self.uiTestRejectedCode, state: $0)) }
            } else if arguments.contains("-ui-testing-signin-cancel") {
                uiTestSignIn = { _ in .canceled }
            }
            // A sign-in run starts with no token, as a real launch with no Keychain token. With
            // `-ui-testing-token-expired` it starts with a token the test network refuses, as when
            // Access ends a session, so the first load's 401 brings the welcome page back.
            let expired = arguments.contains("-ui-testing-token-expired")
            token = open || signInRequested && !expired ? nil : "ui-testing"
            uiTestStartedWithoutToken = token == nil
            return
        }
        #endif
        isUITesting = false
        transport = URLSessionTransport()
        fixedToday = nil
        token = Keychain.readToken()
        isOpen = UserDefaults.standard.bool(forKey: Self.openKey)
    }

    /// The API client. In sample-data mode it uses the sample transport and no offline store or diver list, so no
    /// sample reply is saved and no saved reply or list shows.
    var client: APIClient {
        if isSampleMode {
            return APIClient(baseURL: Site.url, token: token, transport: Self.sampleTransport)
        }
        return APIClient(
            baseURL: Site.url, token: token, isOpen: isOpen, province: province, transport: transport,
            store: store,
            diverIndex: DiverIndexStore(file: Self.diverIndexFile(province)))
    }

    /// The provinces Réglages offers: more than one only for an account the server lets pick. The
    /// sample data is Quebec's.
    var provinces: [Province] {
        isSampleMode ? [.qc] : offeredProvinces
    }

    /// The province whose lists and search show: the last choice while it is offered, else Quebec.
    var province: Province {
        Province.shown(chosenProvince, among: provinces)
    }

    /// Keeps the choice; every list then loads that province.
    func choose(_ province: Province) {
        chosenProvince = province
        UserDefaults.standard.set(province.rawValue, forKey: Self.provinceKey)
    }

    /// The diver list for offline name search of a province, in the app's caches beside the replies'
    /// folder.
    private static func diverIndexFile(_ province: Province) -> URL {
        URL.cachesDirectory.appending(
            path: province == .qc ? "diver-index.json" : "diver-index-\(province.rawValue).json")
    }

    private static func removeDiverIndexes() {
        for province in Province.allCases {
            DiverIndexStore(file: diverIndexFile(province)).remove()
        }
    }

    /// Today in Toronto (`YYYY-MM-DD`), which splits the calendar into upcoming and past. Sample-data
    /// mode uses the sample's day (`SampleData.today`).
    var today: String {
        isSampleMode ? SampleData.today : (fixedToday ?? CalendarOrder.torontoToday(Date()))
    }

    /// Runs one call. `signInNeeded` for the token the call was sent with forgets that token
    /// (`forgetToken()`), so the welcome page shows; a late 401 for an older token changes nothing.
    /// `nil` when the task was cancelled.
    func load<T: Sendable>(_ call: (APIClient) async throws -> T) async -> Result<T, APIError>? {
        let sent = token
        do {
            return .success(try await call(client))
        } catch let error as APIError {
            if error == .signInNeeded, token == sent { forgetToken() }
            return .failure(error)
        } catch is CancellationError {
            return nil
        } catch {
            return .failure(.unreachable)
        }
    }

    /// `load` for a call the offline store can answer. `nil` when the task was cancelled.
    func fetch<Value: Sendable>(_ call: (APIClient) async throws -> Loaded<Value>) async -> Fetch<Value>? {
        switch await load(call) {
        case .success(let loaded)?:
            return .loaded(loaded.value, loaded.saved)
        case .failure(let error)?:
            return .failed(error)
        case nil:
            return nil
        }
    }

    /// Asks `/api/v1/info` who is signed in; Réglages shows the email. A reply that names nobody,
    /// with or without a token sent, means the site is open without a sign-in.
    func refreshInfo() async {
        guard case .success(let fresh)? = await load({ try await $0.info() }) else {
            return
        }
        info = fresh
        guard !isSampleMode else { return }
        setOpen(fresh.signedInAs == nil)
        offeredProvinces = Province.offered(fresh.provinces)
        UserDefaults.standard.set(offeredProvinces.map(\.rawValue), forKey: Self.offeredProvincesKey)
    }

    /// Loads what the followed rows show: the divers' newest results and, with a club followed, the
    /// club list. With `keepingLoaded` (a pull down, a return to the app), a failed load leaves a
    /// loaded reply on screen.
    func refreshFollowed(keepingLoaded: Bool = false) async {
        async let clubs: Void = refreshFollowedClubs(keepingLoaded: keepingLoaded)
        await refreshFollowedDivers(keepingLoaded: keepingLoaded)
        await clubs
    }

    private func refreshFollowedClubs(keepingLoaded: Bool) async {
        let ids = clubFollows.ids
        let provinces = self.provinces
        guard !ids.isEmpty, let next = await fetch({ try await $0.clubs(holding: ids, in: provinces) }) else { return }
        if keepingLoaded, case .failed = next, case .loaded = clubList { return }
        clubList = next
    }

    /// Loads the newest result of each followed diver, then follows the kept diver instead of each
    /// merged one.
    private func refreshFollowedDivers(keepingLoaded: Bool) async {
        let ids = follows.ids
        guard !ids.isEmpty, let next = await fetch({ try await $0.latestResults(for: ids) }) else { return }
        if keepingLoaded, case .failed = next, case .loaded = followed { return }
        followed = next
        if case .loaded(let reply, _) = next { applyMerges(reply.merged) }
    }

    /// The error the followed rows show, the divers' first.
    var followedErrorShown: APIError? {
        if !follows.ids.isEmpty, case .failed(let error) = followed { return error }
        if !clubFollows.ids.isEmpty, case .failed(let error) = clubList { return error }
        return nil
    }

    /// The `refreshFollowed(saying:)` calls still loading.
    @ObservationIgnored private var followedLoads = 0

    /// `refreshFollowed` for a screen that shows the followed rows, then says the error they show.
    /// Réglages and the tab under it load together after a change of follows, so only the last load to
    /// end speaks, also when that is one a closed Réglages cancelled.
    func refreshFollowed(saying t: AppText) async {
        followedLoads += 1
        await refreshFollowed()
        followedLoads -= 1
        if followedLoads == 0 { announceError(followedErrorShown, in: t) }
    }

    /// Has VoiceOver say what just changed on screen away from its focus. Nothing cuts an `urgent`
    /// one off, such as an error that shows while Safari's sheet closes.
    func announce(_ text: String, urgent: Bool = false) {
        #if DEBUG
        uiTestAnnouncements.append(text)
        #endif
        var words = AttributedString(text)
        words.accessibilitySpeechAnnouncementPriority = urgent ? .high : .default
        AccessibilityNotification.Announcement(words).post()
    }

    /// Announces the error of a load a screen just showed. Not `signInNeeded`: the welcome page
    /// replaces that screen.
    func announceError(_ error: APIError?, in t: AppText) {
        guard let error, error != .signInNeeded else { return }
        announce(error.message(t.lang), urgent: true)
    }

    /// Downloads the diver list for offline name search when the device's copy is missing or a day
    /// old (`APIClient.refreshDiverIndex`). Never in sample-data mode or signed out; a failure
    /// changes nothing and shows no sign-in.
    func refreshDiverIndex() async {
        guard !isSampleMode, showsTabs else { return }
        await client.refreshDiverIndex()
    }

    /// Puts the followed divers and the app's language where the home-screen widget reads them, then
    /// reloads the widget, so a sign-in or a sign-out shows there at once. Never in a UI test or with
    /// the sample data.
    func updateWidget(language: LanguageChoice) {
        #if DEBUG
        if let uiTestWidgetFixtures {
            Keychain.save(token: Keychain.widgetFixturesPrefix + uiTestWidgetFixtures)
            saveWidgetSettings(language: language)
            WidgetCenter.shared.reloadAllTimelines()
            return
        }
        #endif
        guard !isUITesting, !isSampleMode else { return }
        saveWidgetSettings(language: language)
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func saveWidgetSettings(language: LanguageChoice) {
        Keychain.save(
            WidgetSettings(
                follows: follows.ids, language: language.rawValue,
                province: province == .qc ? nil : province.rawValue,
                open: isOpen ? true : nil))
    }

    /// The reply's results of divers this device still follows, in the reply's order.
    func shownFollowed(_ reply: LatestResultsReply) -> [FollowedResult] {
        reply.results.filter { follows.contains($0.athlete.id) }
    }

    /// True once the followed divers' reply has loaded and lists none of the divers this device
    /// still follows: the API leaves out a diver with no visible result. Athlètes then hides Suivis
    /// and Réglages says no diver is followed, as the web does (`worker/app/render.ts:990-997`,
    /// `:1410-1419`). False while loading or after an error.
    var followedShowsNone: Bool {
        guard case .loaded(let reply, _) = followed else { return false }
        return shownFollowed(reply).isEmpty
    }

    /// The followed clubs the list still has, newest follow first.
    func shownClubs(_ reply: ClubsReply) -> [ClubItem] {
        clubFollows.pick(reply.clubs, id: \.id)
    }

    /// True while a club is followed and, once the list has loaded, the list has at least one of them.
    var showsFollowedClubs: Bool {
        guard !clubFollows.ids.isEmpty else { return false }
        guard case .loaded(let reply, _) = clubList else { return true }
        return !shownClubs(reply).isEmpty
    }

    /// Changes with each follow and unfollow of a diver or a club: part of the key of the screens'
    /// reload tasks.
    var followsStamp: String {
        (follows.ids + clubFollows.ids).joined(separator: ",")
    }

    func followClub(_ id: String) {
        clubFollows.follow(id)
        saveFollows(clubFollows, Self.clubFollowsKey)
    }

    func unfollowClub(_ id: String) {
        clubFollows.unfollow(id)
        saveFollows(clubFollows, Self.clubFollowsKey)
    }

    /// Follows the diver; from the 2nd day of use the follow may ask for a rating (`ReviewPrompt`).
    func follow(_ id: String) {
        follows.follow(id)
        saveFollows(follows, Self.followsKey)
        if reviewPrompt.asksOnFollow(at: Date(), version: Self.appVersion, signedInAt: signedInAt) {
            askForReview()
        }
    }

    func unfollow(_ id: String) {
        follows.unfollow(id)
        saveFollows(follows, Self.followsKey)
    }

    /// The app came to the foreground (`RootView`): keeps the day of use and, at the first open of the
    /// 3rd day of use, asks for a rating (`ReviewPrompt`).
    func appOpened(at now: Date = Date()) {
        let before = reviewPrompt
        let asks = reviewPrompt.opened(at: now, in: .current, version: Self.appVersion, signedInAt: signedInAt)
        if reviewPrompt != before { saveReviewPrompt() }
        if asks { askForReview() }
    }

    /// Keeps that the app asked in this version and counts the ask; `RootView` then shows Apple's
    /// prompt. Never on the welcome page, while a sign-in runs, or with the sample data.
    private func askForReview() {
        guard showsTabs, !isSigningIn, !isSampleMode else { return }
        reviewPrompt.asked(in: Self.appVersion)
        saveReviewPrompt()
        reviewAsks += 1
    }

    /// Replaces merged diver ids with the kept ones; changes nothing when none is followed.
    func applyMerges(_ merged: [String: String]) {
        var next = follows
        next.applyMerges(merged)
        guard next != follows else { return }
        follows = next
        saveFollows(follows, Self.followsKey)
    }

    /// A sign-in traded its code for the Access token (`signIn(with:)`).
    private func signedIn(token: String) {
        if !isUITesting { Keychain.save(token: token) }
        self.token = token
        signedInAt = Date()
    }

    /// Trades the one-time code from the HTTPS callback and the PKCE verifier for the Access token,
    /// on the model's transport (it never follows a redirect). nil for any refusal or failure.
    private func exchangeSignInCode(_ code: String, codeVerifier: String) async -> String? {
        let request = AccessToken.exchangeRequest(site: Site.url, code: code, codeVerifier: codeVerifier)
        do {
            let (data, response) = try await transport.send(request)
            let token = AccessToken.token(fromExchangeReply: data, response: response)
            if token == nil {
                Log.signIn.error(
                    "sign-in failed: api/v1/app-sign-in/exchange gave no token, status \(response.statusCode)")
            }
            return token
        } catch {
            Log.signIn.error(
                "sign-in failed: api/v1/app-sign-in/exchange got no reply, \(Log.code(of: error), privacy: .public)")
            return nil
        }
    }

    /// The one sign-in action of every "Sign in" button (the welcome page, a list's error). Opens
    /// the Access login in Safari's sheet (ephemeral: it shares no cookies with Safari, so no
    /// Access cookie stays there and every sign-in asks again for a passkey or an emailed code)
    /// with a new `state` and PKCE challenge, then trades the code in the HTTPS callback for the
    /// token. When the person closes Safari's sheet, nothing shows; any other failure, a callback
    /// without the sent `state` and a code, or a refused exchange sets `signInFailed` and sends no
    /// authenticated request. A call while one runs returns at once.
    func signIn(with session: WebAuthenticationSession) async {
        guard !isSigningIn else { return }
        isSigningIn = true
        signInFailed = false
        defer { isSigningIn = false }
        let state = AccessToken.newState()
        let verifier = AccessToken.newCodeVerifier()
        let challenge = AccessToken.codeChallenge(for: verifier)
        do {
            #if DEBUG
            // UI tests never open the real browser session: the seam returns a fixed callback or a cancel.
            let callback: URL
            if isUITesting {
                guard case .callback(let url)? = uiTestSignIn?(state) else { return }
                callback = url
            } else {
                callback = try await authenticate(session, state: state, challenge: challenge)
            }
            #else
            let callback = try await authenticate(session, state: state, challenge: challenge)
            #endif
            guard let code = AccessToken.code(from: callback, state: state) else {
                Log.signIn.error("sign-in failed: the callback has no code for this attempt")
                signInFailed = true
                return
            }
            guard let newToken = await exchangeSignInCode(code, codeVerifier: verifier) else {
                signInFailed = true
                return
            }
            signedIn(token: newToken)
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            // Closed by the person: no error. iOS may give the same code when it could not open the sheet.
            Log.signIn.notice("sign-in sheet closed without a callback")
        } catch {
            Log.signIn.error("sign-in failed: login sheet, \(Log.code(of: error), privacy: .public)")
            signInFailed = true
        }
    }

    private func authenticate(_ session: WebAuthenticationSession, state: String, challenge: String) async throws -> URL {
        try await session.authenticate(
            using: AccessToken.signInURL(site: Site.url, state: state, codeChallenge: challenge),
            callback: .https(host: AccessToken.callbackHost, path: AccessToken.callbackPath),
            preferredBrowserSession: .ephemeral,
            additionalHeaderFields: [:])
    }

    /// "Explorer avec des données d'exemple": leaves the welcome page, and every screen reloads from
    /// the bundled sample files. The follows start empty and stay in memory.
    func startSampleMode() {
        isSampleMode = true
        token = Self.sampleToken
        info = nil
        follows = FollowList()
        clubFollows = FollowList()
        followed = .loading
        clubList = .loading
        signInFailed = false
    }

    /// "Quitter les données d'exemple" in Réglages: the device's own follows come back and the
    /// welcome page shows, as at a launch with no token.
    func leaveSampleMode() {
        isSampleMode = false
        token = nil
        info = nil
        follows = Self.savedFollows(Self.followsKey)
        clubFollows = Self.savedFollows(Self.clubFollowsKey)
        followed = .loading
        clubList = .loading
    }

    /// Forgets the token, the kept replies and the diver list, then the welcome page shows. The login sheet is
    /// ephemeral, so Safari holds no Access session and sign-out needs no logout call. The follows stay: they
    /// are ids picked on this device and show nothing until
    /// someone signs in again. The kept replies and the list go after the token, so no load saves one
    /// again.
    func signOut() {
        if !isUITesting { Keychain.deleteToken() }
        token = nil
        info = nil
        followed = .loading
        clubList = .loading
        offeredProvinces = [.qc]
        UserDefaults.standard.removeObject(forKey: Self.offeredProvincesKey)
        store.removeAll()
        Self.removeDiverIndexes()
    }

    /// Access refused the token (its session ended): forgets it in memory and in the Keychain, with
    /// the signed-in reply, so the welcome page shows. The kept replies, the diver list and the
    /// follows stay: the same person signs in again.
    private func forgetToken() {
        // With no token there is no session to end: the refusal is already in the network log.
        if token != nil { Log.signIn.notice("session refused: back to the welcome page") }
        if !isUITesting { Keychain.deleteToken() }
        setOpen(false)
        token = nil
        info = nil
        followed = .loading
        clubList = .loading
    }

    private func setOpen(_ open: Bool) {
        isOpen = open
        if !isUITesting { UserDefaults.standard.set(open, forKey: Self.openKey) }
    }

    /// Saves a follow list on the device; never in sample-data mode.
    private func saveFollows(_ list: FollowList, _ key: String) {
        guard !isSampleMode, let data = try? JSONEncoder().encode(list) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    private static func savedFollows(_ key: String) -> FollowList {
        saved(FollowList.self, key) ?? FollowList()
    }

    /// The device's value of `key`; `nil` when none is saved or it cannot be read.
    private static func saved<Value: Decodable>(_: Value.Type, _ key: String) -> Value? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        do {
            return try JSONDecoder().decode(Value.self, from: data)
        } catch {
            Log.decoding.error("saved \(key, privacy: .public): \(Log.summary(of: error), privacy: .public)")
            return nil
        }
    }

    /// Saves when to ask for a rating on the device, beside the follows.
    private func saveReviewPrompt() {
        guard let data = try? JSONEncoder().encode(reviewPrompt) else { return }
        UserDefaults.standard.set(data, forKey: Self.reviewPromptKey)
    }

    private static func savedReviewPrompt() -> ReviewPrompt {
        saved(ReviewPrompt.self, reviewPromptKey) ?? ReviewPrompt()
    }
}
