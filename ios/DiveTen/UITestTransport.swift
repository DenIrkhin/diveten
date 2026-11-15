#if DEBUG
import DiveTenKit
import Foundation

/// The UI tests' network (`-ui-testing`). Each request gets the JSON file of its route from the
/// folder in `DIVETEN_FIXTURES` (the repo's `api/v1/fixtures/`). With `-ui-testing-signed-out`,
/// every request gets a 401, which `APIClient` turns into `signInNeeded`.
nonisolated enum UITestTransport {
    static func make(fixtures: String, signedOut: Bool) -> StubTransport {
        StubTransport { request in
            guard let url = request.url else { throw URLError(.badURL) }
            if signedOut {
                return try reply(url, status: 401, body: Data(#"{"error":"unauthorized"}"#.utf8))
            }
            guard let name = fileName(for: url.path(percentEncoded: false)) else {
                return try reply(url, status: 404, body: Data(#"{"error":"not_found"}"#.utf8))
            }
            let body = try Data(contentsOf: URL(filePath: fixtures).appending(path: name))
            return try reply(url, status: 200, body: body)
        }
    }

    static func fileName(for path: String) -> String? {
        switch path {
        case "/api/v1/info": "info.json"
        case "/api/v1/meets": "meets.json"
        case "/api/v1/calendar": "calendar.json"
        case "/api/v1/athletes": "athletes-search.json"
        case "/api/v1/clubs": "clubs.json"
        default: nil
        }
    }

    static func reply(_ url: URL, status: Int, body: Data) throws -> (Data, HTTPURLResponse) {
        guard
            let response = HTTPURLResponse(
                url: url, statusCode: status, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"])
        else { throw URLError(.badServerResponse) }
        return (body, response)
    }
}
#endif
