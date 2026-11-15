#if DEBUG
import DiveTenKit
import Foundation

/// The UI tests' network (`-ui-testing`). Each request gets the JSON file of its route from the
/// folder in `DIVETEN_FIXTURES` (the repo's `api/v1/fixtures/`), whatever the slug, ordinal or id
/// asked. With `-ui-testing-signed-out`, every request gets a 401, which `APIClient` turns into
/// `signInNeeded`. With `-ui-testing-offline`, every request fails as with no network, so the
/// client answers from the offline store.
nonisolated enum UITestTransport {
    static func make(fixtures: String, signedOut: Bool, offline: Bool) -> StubTransport {
        StubTransport { request in
            guard let url = request.url else { throw URLError(.badURL) }
            if offline { throw URLError(.notConnectedToInternet) }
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

    /// The fixture of a `/api/v1` path, by the path's shape (`api/v1/README.md`, "Routes").
    static func fileName(for path: String) -> String? {
        let parts = path.split(separator: "/").map(String.init)
        guard parts.count >= 3, parts[0] == "api", parts[1] == "v1" else { return nil }
        let rest = Array(parts.dropFirst(2))
        switch (rest[0], rest.count) {
        case ("info", 1): return "info.json"
        case ("meets", 1): return "meets.json"
        case ("meets", 2): return "meet.json"
        case ("meets", 4) where rest[2] == "events": return "event.json"
        case ("meets", 6) where rest[2] == "events" && rest[4] == "entries": return "entry.json"
        case ("calendar", 1): return "calendar.json"
        case ("athletes", 1): return "athletes-search.json"
        case ("athletes", 2): return rest[1] == "latest" ? "athletes-latest.json" : "athlete.json"
        case ("clubs", 1): return "clubs.json"
        case ("clubs", 2): return "club.json"
        default: return nil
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
