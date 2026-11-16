import Foundation

/// The Access token: how the app gets it back from Safari's login sheet, and the header it goes in.
public enum AccessToken {
    public static let header = "cf-access-token"
    /// The app's URL scheme. The Worker's `/api/v1/app-sign-in` sends the token to
    /// `diveten://signed-in?state=…&token=…` (api/v1/README.md, App sign-in).
    public static let callbackScheme = "diveten"
    private static let callbackHost = "signed-in"

    /// A new sign-in's `state`: 32 random bytes as 64 lower-case hex digits.
    public static func newState() -> String {
        var generator = SystemRandomNumberGenerator()
        return (0..<32).map { _ in
            String(format: "%02x", UInt32(UInt8.random(in: .min ... .max, using: &generator)))
        }.joined()
    }

    /// The page Safari's login sheet opens: `<site>/api/v1/app-sign-in?state=<state>`.
    public static func signInURL(site: URL, state: String) -> URL {
        site.appending(path: "api/v1/app-sign-in")
            .appending(queryItems: [URLQueryItem(name: "state", value: state)])
    }

    /// The token in a `diveten://signed-in` callback whose `state` is the one the app sent; nil for
    /// another URL, another state, or no token.
    public static func from(callback: URL, state: String) -> String? {
        guard callback.scheme == callbackScheme, callback.host() == callbackHost,
            let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
            items.first(where: { $0.name == "state" })?.value == state,
            let token = items.first(where: { $0.name == "token" })?.value, !token.isEmpty
        else { return nil }
        return token
    }
}
