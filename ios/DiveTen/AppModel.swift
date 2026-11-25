import DiveTenKit
import Foundation
import Observation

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
/// the followed divers, the signed-in reply, whether the sign-in sheet shows, and sample-data mode.
@Observable
final class AppModel {
    static let siteHost = "diveten.com"
    static let siteURL = URL(string: "https://\(siteHost)")!
    private static let followsKey = "follows"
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
        URL(string: "https://\(siteHost)/api/v1/app-sign-in/callback#code=\(code)&state=\(state)")!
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
    #endif
    private let transport: any HTTPTransport
    /// The last good replies, in the app's caches: device backups leave them out.
    private let store: OfflineStore
    /// The diver list for offline name search, in the app's caches beside the replies' folder.
    private let diverIndex: DiverIndexStore
    /// The UI tests' today (`DIVETEN_TODAY`); `nil` means today in Toronto.
    private let fixedToday: String?
    private(set) var token: String? = nil
    private(set) var info: Info? = nil
    /// The divers followed on this device, kept in `UserDefaults`.
    private(set) var follows: FollowList
    /// The newest result of each followed diver, for Athlètes and Réglages.
    private(set) var followed: Fetch<LatestResultsReply> = .loading
    var isSignInShown = false
    /// Sample-data mode, from the sign-in sheet's "Explorer avec des données d'exemple": every reply
    /// comes from the sample files bundled in the app. The device keeps nothing from it: no token
    /// in the Keychain, no saved reply, no follow. A relaunch starts without it.
    private(set) var isSampleMode = false

    init(
        arguments: [String] = ProcessInfo.processInfo.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        let folder = URL.cachesDirectory.appending(path: "offline-replies")
        store = OfflineStore(folder: folder)
        let indexFile = URL.cachesDirectory.appending(path: "diver-index.json")
        diverIndex = DiverIndexStore(file: indexFile)
        follows = Self.savedFollows()
        #if DEBUG
        if arguments.contains("-ui-testing") {
            assert(AppText.missingWords().isEmpty, "Localizable.xcstrings lacks \(AppText.missingWords())")
            let offline = arguments.contains("-ui-testing-offline")
            // An online run starts with no saved replies and no diver list; an offline run reads the run before's.
            if !offline {
                try? FileManager.default.removeItem(at: folder)
                try? FileManager.default.removeItem(at: indexFile)
            }
            isUITesting = true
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
                requestLog: uiTestRequestLog)
            fixedToday = environment["DIVETEN_TODAY"]
            if let ids = environment["DIVETEN_FOLLOWS"] {
                follows = FollowList(ids: ids.split(separator: ",").map(String.init))
            }
            // The seam stands in for the browser session only: the callback parser, the exchange
            // request and the token flow are the production code.
            if arguments.contains("-ui-testing-signin-callback") {
                uiTestSignIn = { .callback(Self.uiTestCallback(code: Self.uiTestSignInCode, state: $0)) }
            } else if arguments.contains("-ui-testing-signin-rejected") {
                uiTestSignIn = { .callback(Self.uiTestCallback(code: Self.uiTestRejectedCode, state: $0)) }
            } else if arguments.contains("-ui-testing-signin-cancel") {
                uiTestSignIn = { _ in .canceled }
            }
            // A sign-in run starts signed out with the sheet up, as a real launch with no Keychain token.
            uiTestStartedWithoutToken = signInRequested && token == nil
            token = signInRequested ? nil : "ui-testing"
            isSignInShown = signInRequested
            return
        }
        #endif
        isUITesting = false
        transport = URLSessionTransport()
        fixedToday = nil
        token = Keychain.readToken()
        isSignInShown = token == nil
    }

    /// The API client. In sample-data mode it uses the sample transport and no offline store or diver list, so no
    /// sample reply is saved and no saved reply or list shows.
    var client: APIClient {
        if isSampleMode {
            return APIClient(baseURL: Self.siteURL, token: token, transport: Self.sampleTransport)
        }
        return APIClient(baseURL: Self.siteURL, token: token, transport: transport, store: store, diverIndex: diverIndex)
    }

    /// Today in Toronto (`YYYY-MM-DD`), which splits the calendar into upcoming and past. Sample-data
    /// mode uses the sample's day (`SampleData.today`).
    var today: String {
        isSampleMode ? SampleData.today : (fixedToday ?? CalendarOrder.torontoToday(Date()))
    }

    /// Runs one call. `signInNeeded` shows the sign-in sheet. `nil` when the task was cancelled.
    func load<T: Sendable>(_ call: (APIClient) async throws -> T) async -> Result<T, APIError>? {
        do {
            return .success(try await call(client))
        } catch let error as APIError {
            if error == .signInNeeded { isSignInShown = true }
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

    /// Asks `/api/v1/info` who is signed in; Réglages shows the email.
    func refreshInfo() async {
        guard token != nil, case .success(let fresh)? = await load({ try await $0.info() }) else {
            return
        }
        info = fresh
    }

    /// Loads the newest result of each followed diver, then follows the kept diver instead of each
    /// merged one.
    func refreshFollowed() async {
        let ids = follows.ids
        guard !ids.isEmpty, let next = await fetch({ try await $0.latestResults(for: ids) }) else { return }
        followed = next
        if case .loaded(let reply, _) = next { applyMerges(reply.merged) }
    }

    /// Downloads the diver list for offline name search when the device's copy is missing or a day
    /// old (`APIClient.refreshDiverIndex`). Never in sample-data mode or signed out; a failure
    /// changes nothing and shows no sign-in.
    func refreshDiverIndex() async {
        guard !isSampleMode, token != nil else { return }
        await client.refreshDiverIndex()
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

    func follow(_ id: String) {
        follows.follow(id)
        saveFollows()
    }

    func unfollow(_ id: String) {
        follows.unfollow(id)
        saveFollows()
    }

    /// Replaces merged diver ids with the kept ones; changes nothing when none is followed.
    func applyMerges(_ merged: [String: String]) {
        var next = follows
        next.applyMerges(merged)
        guard next != follows else { return }
        follows = next
        saveFollows()
    }

    /// The sign-in sheet traded its code for the Access token (`SignInView`).
    func signedIn(token: String) {
        if !isUITesting { Keychain.save(token: token) }
        self.token = token
        isSignInShown = false
    }

    /// Trades the one-time code from the HTTPS callback and the PKCE verifier for the Access token,
    /// on the model's transport (it never follows a redirect). nil for any refusal or failure.
    func exchangeSignInCode(_ code: String, codeVerifier: String) async -> String? {
        let request = AccessToken.exchangeRequest(site: Self.siteURL, code: code, codeVerifier: codeVerifier)
        guard let (data, response) = try? await transport.send(request) else { return nil }
        return AccessToken.token(fromExchangeReply: data, response: response)
    }

    /// "Explorer avec des données d'exemple": closes the sign-in sheet, and every screen reloads from
    /// the bundled sample files. The follows start empty and stay in memory.
    func startSampleMode() {
        isSampleMode = true
        token = Self.sampleToken
        info = nil
        follows = FollowList()
        followed = .loading
        isSignInShown = false
    }

    /// "Quitter les données d'exemple" in Réglages: the device's own follows come back and the
    /// sign-in sheet shows, as at a launch with no token.
    func leaveSampleMode() {
        isSampleMode = false
        token = nil
        info = nil
        follows = Self.savedFollows()
        followed = .loading
        isSignInShown = true
    }

    /// Forgets the token, the kept replies and the diver list, then shows the sign-in sheet. The login sheet is
    /// ephemeral, so Safari holds no Access session and sign-out needs no logout call. The follows stay: they
    /// are ids picked on this device and show nothing until
    /// someone signs in again. The kept replies and the list go after the token, so no load saves one
    /// again.
    func signOut() {
        if !isUITesting { Keychain.deleteToken() }
        token = nil
        info = nil
        followed = .loading
        store.removeAll()
        diverIndex.remove()
        isSignInShown = true
    }

    /// Saves the follows on the device; never in sample-data mode.
    private func saveFollows() {
        guard !isSampleMode, let data = try? JSONEncoder().encode(follows) else { return }
        UserDefaults.standard.set(data, forKey: Self.followsKey)
    }

    private static func savedFollows() -> FollowList {
        guard let data = UserDefaults.standard.data(forKey: followsKey),
            let saved = try? JSONDecoder().decode(FollowList.self, from: data)
        else { return FollowList() }
        return saved
    }
}
