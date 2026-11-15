import DiveTenKit
import Foundation
import Observation
import WebKit

/// One reply's state on a screen: loading, the reply (with when it was saved, when it came from
/// the device), or the error.
enum Fetch<Value: Sendable> {
    case loading
    case loaded(Value, SavedCopy?)
    case failed(APIError)
}

/// What the whole app shares: the Access token, the API client built on it with the offline store,
/// the followed divers, the signed-in reply, and whether the sign-in sheet shows.
@Observable
final class AppModel {
    static let siteHost = "diveten.i-den.click"
    static let siteURL = URL(string: "https://\(siteHost)")!
    private static let followsKey = "follows"

    /// `-ui-testing` (Debug builds only): replies come from `api/v1/fixtures/`, the token stays in
    /// memory, and the Keychain and the web view's data are never touched.
    let isUITesting: Bool
    private let transport: any HTTPTransport
    /// The last good replies, in the app's caches: device backups leave them out.
    private let store: OfflineStore
    /// The UI tests' today (`DIVETEN_TODAY`); `nil` means today in Toronto.
    private let fixedToday: String?
    private(set) var token: String? = nil
    private(set) var info: Info? = nil
    /// The divers followed on this device, kept in `UserDefaults`.
    private(set) var follows: FollowList
    /// The newest result of each followed diver, for Athlètes and Réglages.
    private(set) var followed: Fetch<LatestResultsReply> = .loading
    var isSignInShown = false

    init(
        arguments: [String] = ProcessInfo.processInfo.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        let folder = URL.cachesDirectory.appending(path: "offline-replies")
        store = OfflineStore(folder: folder)
        follows = Self.savedFollows()
        #if DEBUG
        if arguments.contains("-ui-testing") {
            assert(AppText.missingWords().isEmpty, "Localizable.xcstrings lacks \(AppText.missingWords())")
            let offline = arguments.contains("-ui-testing-offline")
            // An online run starts with no saved replies; an offline run reads the run before's.
            if !offline { try? FileManager.default.removeItem(at: folder) }
            isUITesting = true
            transport = UITestTransport.make(
                fixtures: environment["DIVETEN_FIXTURES"] ?? "",
                signedOut: arguments.contains("-ui-testing-signed-out"),
                offline: offline)
            fixedToday = environment["DIVETEN_TODAY"]
            if let ids = environment["DIVETEN_FOLLOWS"] {
                follows = FollowList(ids: ids.split(separator: ",").map(String.init))
            }
            token = "ui-testing"
            return
        }
        #endif
        isUITesting = false
        transport = URLSessionTransport()
        fixedToday = nil
        token = Keychain.readToken()
        isSignInShown = token == nil
    }

    var client: APIClient {
        APIClient(baseURL: Self.siteURL, token: token, transport: transport, store: store)
    }

    /// Today in Toronto (`YYYY-MM-DD`), which splits the calendar into upcoming and past.
    var today: String {
        fixedToday ?? CalendarOrder.torontoToday(Date())
    }

    /// The sign-in sheet's page: Access shows its login page, then this JSON reply once signed in.
    var signInURL: URL {
        isUITesting ? URL(string: "about:blank")! : Self.siteURL.appending(path: "api/v1/info")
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

    /// The sign-in sheet found the `CF_Authorization` cookie.
    func signedIn(token: String) {
        if !isUITesting { Keychain.save(token: token) }
        self.token = token
        isSignInShown = false
    }

    /// Forgets the token, all of the sign-in web view's data and the kept replies, then shows the
    /// sign-in sheet. The follows stay: they are ids picked on this device and show nothing until
    /// someone signs in again. The kept replies go after the token, so no load saves one again.
    func signOut() async {
        if !isUITesting {
            Keychain.deleteToken()
            await WKWebsiteDataStore.default().removeData(
                ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        }
        token = nil
        info = nil
        followed = .loading
        store.removeAll()
        isSignInShown = true
    }

    private func saveFollows() {
        guard let data = try? JSONEncoder().encode(follows) else { return }
        UserDefaults.standard.set(data, forKey: Self.followsKey)
    }

    private static func savedFollows() -> FollowList {
        guard let data = UserDefaults.standard.data(forKey: followsKey),
            let saved = try? JSONDecoder().decode(FollowList.self, from: data)
        else { return FollowList() }
        return saved
    }
}
