import DiveTenKit
import Foundation
import Observation
import WebKit

/// What the whole app shares: the Access token, the API client built on it, the signed-in reply,
/// and whether the sign-in sheet shows.
@Observable
final class AppModel {
    static let siteHost = "diveten.i-den.click"
    static let siteURL = URL(string: "https://\(siteHost)")!

    /// `-ui-testing` (Debug builds only): replies come from `api/v1/fixtures/`, the token stays in
    /// memory, and the Keychain and the web view's data are never touched.
    let isUITesting: Bool
    private let transport: any HTTPTransport
    private(set) var token: String? = nil
    private(set) var info: Info? = nil
    var isSignInShown = false

    init(
        arguments: [String] = ProcessInfo.processInfo.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        #if DEBUG
        if arguments.contains("-ui-testing") {
            isUITesting = true
            transport = UITestTransport.make(
                fixtures: environment["DIVETEN_FIXTURES"] ?? "",
                signedOut: arguments.contains("-ui-testing-signed-out"))
            token = "ui-testing"
            return
        }
        #endif
        isUITesting = false
        transport = URLSessionTransport()
        token = Keychain.readToken()
        isSignInShown = token == nil
    }

    var client: APIClient {
        APIClient(baseURL: Self.siteURL, token: token, transport: transport)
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

    /// Asks `/api/v1/info` who is signed in; Réglages shows the email.
    func refreshInfo() async {
        guard token != nil, case .success(let fresh)? = await load({ try await $0.info() }) else {
            return
        }
        info = fresh
    }

    /// The sign-in sheet found the `CF_Authorization` cookie.
    func signedIn(token: String) {
        if !isUITesting { Keychain.save(token: token) }
        self.token = token
        isSignInShown = false
    }

    /// Forgets the token and all of the sign-in web view's data, then shows the sign-in sheet.
    func signOut() async {
        if !isUITesting {
            Keychain.deleteToken()
            await WKWebsiteDataStore.default().removeData(
                ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        }
        token = nil
        info = nil
        isSignInShown = true
    }
}
