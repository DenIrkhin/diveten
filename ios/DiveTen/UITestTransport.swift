#if DEBUG
import DiveTenKit
import Foundation

/// The UI tests' network (`-ui-testing`). Each request gets its route's JSON file (`SampleData`) from
/// the folder in `DIVETEN_FIXTURES` (the repo's `api/v1/fixtures/`), whatever the slug, ordinal or id
/// asked. With `-ui-testing-signed-out`, every request gets a 401, which `APIClient` turns into
/// `signInNeeded`. With `-ui-testing-offline`, every request fails as with no network, so the
/// client answers from the offline store.
nonisolated enum UITestTransport {
    static func make(fixtures: String, signedOut: Bool, offline: Bool) -> StubTransport {
        let files = SampleData.transport { name in
            try Data(contentsOf: URL(filePath: fixtures).appending(path: name))
        }
        return StubTransport { request in
            guard let url = request.url else { throw URLError(.badURL) }
            if offline { throw URLError(.notConnectedToInternet) }
            if signedOut {
                return try SampleData.reply(url, status: 401, body: Data(#"{"error":"unauthorized"}"#.utf8))
            }
            return try await files.send(request)
        }
    }
}
#endif
