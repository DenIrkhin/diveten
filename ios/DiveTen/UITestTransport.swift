#if DEBUG
import DiveTenKit
import Foundation

/// The UI tests' network (`-ui-testing`). Each request gets its route's JSON file (`SampleData`) from
/// the folder in `DIVETEN_FIXTURES` (the repo's `api/v1/fixtures/`), whatever the slug, ordinal or id
/// asked. With `-ui-testing-signed-out`, every request gets a 401, which `APIClient` turns into
/// `signInNeeded`. With `-ui-testing-offline`, every request fails as with no network, so the
/// client answers from the offline store. With a `-ui-testing-signin-*` argument (`signIn`), the
/// app-sign-in exchange answers a fake token for the fixed test code and `invalid_grant` for any
/// other; every other request gets a 401 unless it carries that fake token, and `/api/v1/info`
/// then names `viewer@example.test`.
nonisolated enum UITestTransport {
    static func make(fixtures: String, signedOut: Bool, offline: Bool, signIn: Bool) -> StubTransport {
        let files = SampleData.transport { name in
            try Data(contentsOf: URL(filePath: fixtures).appending(path: name))
        }
        return StubTransport { request in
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
            return try await files.send(request)
        }
    }
}
#endif
