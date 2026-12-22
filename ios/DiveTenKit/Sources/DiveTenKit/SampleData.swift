import Foundation

/// The sample replies: one JSON file for each `/api/v1` route, plus files only the app's copies hold:
/// one for each meet, athlete and club past the first, so each row opens its own page, one for each
/// event that must show its own ranking (`event-<slug>-<ordinal>.json`, today the two
/// standings-only events), one for each other pair of divers compared
/// (`compare-<id>-<otherId>.json`), and the latest result of every sample diver, so following any of them
/// lists them. The app's sample-data
/// mode reads the copies bundled from `ios/DiveTen/SampleData/`; the UI tests read the repo's
/// `api/v1/fixtures/`, which holds only the route files. The route files are the same in both
/// folders (`SampleDataTests`).
public enum SampleData {
    /// The day sample-data mode takes as today: `calendar.json` then has an upcoming dated meet, an
    /// undated meet and a past meet, as in the UI tests.
    public static let today = "2026-11-15"

    /// Every file `fileName(for:)` returns.
    public static let fileNames = [
        "athlete.json", "athlete-bests.json", "athletes-index.json", "athletes-latest.json",
        "athletes-search.json", "athlete-place.json", "calendar.json", "club.json", "clubs.json", "compare.json",
        "dive.json", "entry.json", "event.json", "info.json", "meet.json", "meets.json", "rankings.json",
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
        case ("rankings", 1): return "rankings.json"
        case ("athletes", 1): return "athletes-search.json"
        case ("athletes", 2):
            switch rest[1] {
            case "latest": return "athletes-latest.json"
            case "index": return "athletes-index.json"
            default: return "athlete.json"
            }
        case ("athletes", 3) where rest[2] == "personal-bests": return "athlete-bests.json"
        case ("athletes", 6) where rest[2] == "places": return "athlete-place.json"
        case ("athletes", 4) where rest[2] == "compare": return "compare.json"
        case ("clubs", 1): return "clubs.json"
        case ("clubs", 2): return "club.json"
        case ("dives", 2): return "dive.json"
        default: return nil
        }
    }

    /// The file only the app's copies hold for a path, which the transport reads before the route's
    /// file: a meet, athlete, club or dive's own page (`meet-<slug>.json`, `athlete-<id>.json`,
    /// `club-<id>.json`, `dive-<code>.json`), an event's own ranking (`event-<slug>-<ordinal>.json`), or every sample
    /// diver's latest result for `athletes/latest` (`athletes-latest-all.json`); none for
    /// `athletes/index`; `nil` for every other path.
    static func appFileName(for path: String) -> String? {
        let parts = path.split(separator: "/").map(String.init)
        guard parts.count >= 4, parts[0] == "api", parts[1] == "v1" else { return nil }
        switch (parts[2], parts.count) {
        case ("meets", 4): return "meet-\(parts[3]).json"
        case ("meets", 6) where parts[4] == "events": return "event-\(parts[3])-\(parts[5]).json"
        case ("athletes", 4):
            switch parts[3] {
            case "latest": return "athletes-latest-all.json"
            case "index": return nil
            default: return "athlete-\(parts[3]).json"
            }
        case ("athletes", 5) where parts[4] == "personal-bests": return "athlete-bests-\(parts[3]).json"
        case ("athletes", 6) where parts[4] == "compare": return "compare-\(parts[3])-\(parts[5]).json"
        case ("clubs", 4): return "club-\(parts[3]).json"
        case ("dives", 4): return "dive-\(parts[3]).json"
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

    /// Answers each request with the app's own file for its path when `read` finds one
    /// (`appFileName(for:)`), else its route's file, as `read` returns it; a path with no route file
    /// gets a 404 `{"error":"not_found"}`.
    public static func transport(read: @escaping @Sendable (String) throws -> Data) -> StubTransport {
        StubTransport { request in
            guard let url = request.url else { throw URLError(.badURL) }
            let path = url.path(percentEncoded: false)
            guard let name = fileName(for: path) else {
                return try reply(url, status: 404, body: Data(#"{"error":"not_found"}"#.utf8))
            }
            if let appName = appFileName(for: path), let body = try? read(appName) {
                return try reply(url, status: 200, body: body)
            }
            return try reply(url, status: 200, body: try read(name))
        }
    }
}
