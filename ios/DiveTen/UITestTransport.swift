#if DEBUG
import DiveTenKit
import Foundation
import Synchronization

/// What the UI-test network was asked, for the sign-in proof: each request's path and whether it
/// carried the access-token header. Never a token, code, verifier, body or header value.
nonisolated final class UITestRequestLog: Sendable {
    private let requests = Mutex<[(path: String, authenticated: Bool)]>([])

    func record(_ request: URLRequest) {
        let path = request.url?.path(percentEncoded: false) ?? ""
        let authenticated = request.value(forHTTPHeaderField: AccessToken.header) != nil
        requests.withLock { $0.append((path, authenticated)) }
    }

    var summary: String {
        requests.withLock { all in
            let exchange = all.filter { $0.path == "/api/v1/app-sign-in/exchange" }.count
            let api = all.filter { $0.path != "/api/v1/app-sign-in/exchange" }
            return "exchange_requests=\(exchange) authenticated_requests=\(api.filter(\.authenticated).count) api_requests=\(api.count)"
        }
    }
}

/// The UI tests' network (`-ui-testing`). Each request gets its route's JSON file (`SampleData`) from
/// the folder in `DIVETEN_FIXTURES` (the repo's `api/v1/fixtures/`), whatever the slug, ordinal or id
/// asked. With `-ui-testing-signed-out`, every request gets a 401, which `APIClient` turns into
/// `signInNeeded`. With `-ui-testing-offline`, every request fails as with no network, so the
/// client answers from the offline store. With a `-ui-testing-signin-*` argument (`signIn`), the
/// app-sign-in exchange answers a fake token for the fixed test code and `invalid_grant` for any
/// other; every other request gets a 401 unless it carries that fake token, and `/api/v1/info`
/// then names `viewer@example.test`. A request to hide a profile or to delete the sign-in is answered
/// as stored, or with `-ui-testing-requests-unavailable` as a server without those routes answers it
/// (405).
nonisolated enum UITestTransport {
    static func make(
        fixtures: String, signedOut: Bool, offline: Bool, signIn: Bool, requestsUnavailable: Bool,
        requestLog: UITestRequestLog
    ) -> StubTransport {
        let files = SampleData.transport { name in
            try Data(contentsOf: URL(filePath: fixtures).appending(path: name))
        }
        return StubTransport { request in
            requestLog.record(request)
            guard let url = request.url else { throw URLError(.badURL) }
            if offline { throw URLError(.notConnectedToInternet) }
            if signIn {
                if url.path(percentEncoded: false) == "/api/v1/app-sign-in/exchange" {
                    let sent = try? JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
                    if sent?["code"] == AppModel.uiTestSignInCode {
                        let body = Data(#"{"token":"\#(AppModel.uiTestExchangedToken)"}"#.utf8)
                        return try SampleData.reply(url, status: 200, body: body)
                    }
                    return try SampleData.reply(url, status: 400, body: Data(#"{"error":"invalid_grant"}"#.utf8))
                }
                guard request.value(forHTTPHeaderField: AccessToken.header) == AppModel.uiTestExchangedToken else {
                    return try SampleData.reply(url, status: 401, body: Data(#"{"error":"unauthorized"}"#.utf8))
                }
                if url.path(percentEncoded: false) == "/api/v1/info" {
                    let body = Data(#"{"apiVersion":1,"signedInAs":"viewer@example.test"}"#.utf8)
                    return try SampleData.reply(url, status: 200, body: body)
                }
            }
            if signedOut {
                return try SampleData.reply(url, status: 401, body: Data(#"{"error":"unauthorized"}"#.utf8))
            }
            if url.path(percentEncoded: false).hasSuffix("/hide-request")
                || url.path(percentEncoded: false).hasSuffix("/sign-in-removal")
            {
                return requestsUnavailable
                    ? try SampleData.reply(url, status: 405, body: Data(#"{"error":"method_not_allowed"}"#.utf8))
                    : try SampleData.reply(url, status: 201, body: Data(#"{"status":"received"}"#.utf8))
            }
            return try await files.send(request)
        }
    }
}
#endif
