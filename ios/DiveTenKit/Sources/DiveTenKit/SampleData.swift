import Foundation

/// The sample replies: one JSON file for each `/api/v1` route. The app's sample-data mode reads the
/// copies bundled from `ios/DiveTen/SampleData/`; the UI tests read the repo's `api/v1/fixtures/`.
/// Both folders hold the same files (`SampleDataTests`).
public enum SampleData {
    /// The day sample-data mode takes as today: `calendar.json` then has an upcoming dated meet, an
    /// undated meet and a past meet, as in the UI tests.
    public static let today = "2026-11-15"

    /// Every file `fileName(for:)` returns.
    public static let fileNames = [
        "athlete.json", "athletes-latest.json", "athletes-search.json", "calendar.json", "club.json",
        "clubs.json", "entry.json", "event.json", "info.json", "meet.json", "meets.json",
    ]

    /// The file of a `/api/v1` path, by the path's shape (`api/v1/README.md`, "Routes"), whatever
    /// the slug, ordinal or id asked.
    public static func fileName(for path: String) -> String? {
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

    /// A JSON reply with this status.
    public static func reply(_ url: URL, status: Int, body: Data) throws -> (Data, HTTPURLResponse) {
        guard
            let response = HTTPURLResponse(
                url: url, statusCode: status, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"])
        else { throw URLError(.badServerResponse) }
        return (body, response)
    }

    /// Answers each request with its route's file, as `read` returns it; a path with no file gets a
    /// 404 `{"error":"not_found"}`.
    public static func transport(read: @escaping @Sendable (String) throws -> Data) -> StubTransport {
        StubTransport { request in
            guard let url = request.url else { throw URLError(.badURL) }
            guard let name = fileName(for: url.path(percentEncoded: false)) else {
                return try reply(url, status: 404, body: Data(#"{"error":"not_found"}"#.utf8))
            }
            return try reply(url, status: 200, body: try read(name))
        }
    }
}
