import Foundation

/// The DiveTen website the app and its widget read.
public enum Site {
    public static let host = "diveten.com"
    public static let url = URL(string: "https://\(host)")!
}

/// The website's address of a result (`/meets/{slug}/{event}/{entry}`, or `/meets/{slug}/{event}`):
/// a tap on the widget opens the app with it, and the app reads it back.
public enum ResultLink: Equatable, Sendable {
    case entry(slug: String, event: Int, entry: Int)
    case event(slug: String, event: Int)

    /// The entry's dives, or its event when the booklet prints the entry only in the final standings.
    public init(_ result: AthleteResult) {
        if result.entry.hasDives ?? true {
            self = .entry(slug: result.meet.slug, event: result.event.ordinal, entry: result.entry.ordinal)
        } else {
            self = .event(slug: result.meet.slug, event: result.event.ordinal)
        }
    }

    public var url: URL {
        switch self {
        case .entry(let slug, let event, let entry):
            Site.url.appending(components: "meets", slug, "\(event)", "\(entry)")
        case .event(let slug, let event):
            Site.url.appending(components: "meets", slug, "\(event)")
        }
    }

    /// `nil` for any other address, such as the sign-in callback.
    public init?(_ url: URL) {
        let parts = url.pathComponents
        guard url.scheme == "https", url.host() == Site.host, parts.count == 4 || parts.count == 5,
            parts[1] == "meets", let event = Int(parts[3])
        else { return nil }
        if parts.count == 4 {
            self = .event(slug: parts[2], event: event)
        } else {
            guard let entry = Int(parts[4]) else { return nil }
            self = .entry(slug: parts[2], event: event, entry: entry)
        }
    }
}
