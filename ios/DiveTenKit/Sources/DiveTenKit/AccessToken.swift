import CryptoKit
import Foundation

/// The Access token: how the app gets it from the Worker's one-time code, and the header it goes in.
///
/// Sign-in (api/v1/README.md, App sign-in): the app opens `signInURL` in Safari's login sheet with a
/// `state` and a PKCE challenge (the URL-safe SHA-256 of a secret verifier it keeps in memory). The
/// Worker answers with a redirect to the fixed HTTPS callback, `https://diveten.com` +
/// `callbackPath`, carrying a one-time `code` and the `state` in the URL fragment. The app then
/// POSTs the code and the verifier to the exchange route and receives the token, never in a URL.
public enum AccessToken {
    public static let header = "cf-access-token"
    /// The host and path of the HTTPS callback, a universal link only DiveTen can claim.
    public static let callbackHost = "diveten.com"
    public static let callbackPath = "/api/v1/app-sign-in/callback"

    /// A new sign-in's `state`: 32 random bytes as 64 lower-case hex digits.
    public static func newState() -> String {
        var generator = SystemRandomNumberGenerator()
        return (0..<32).map { _ in
            String(format: "%02x", UInt32(UInt8.random(in: .min ... .max, using: &generator)))
        }.joined()
    }

    /// A new PKCE verifier: 32 random bytes as 43 base64url characters without padding.
    public static func newCodeVerifier() -> String {
        var generator = SystemRandomNumberGenerator()
        let bytes = (0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) }
        return base64URL(Data(bytes))
    }

    /// The PKCE challenge of a verifier: base64url, without padding, of its SHA-256.
    public static func codeChallenge(for verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    /// The page Safari's login sheet opens:
    /// `<site>/api/v1/app-sign-in/start?state=<state>&code_challenge=<challenge>&code_challenge_method=S256`.
    public static func signInURL(site: URL, state: String, codeChallenge: String) -> URL {
        site.appending(path: "api/v1/app-sign-in/start")
            .appending(queryItems: [
                URLQueryItem(name: "state", value: state),
                URLQueryItem(name: "code_challenge", value: codeChallenge),
                URLQueryItem(name: "code_challenge_method", value: "S256"),
            ])
    }

    /// The code in the HTTPS callback whose `state` is the one the app sent; nil for another URL,
    /// another state, a code in the query instead of the fragment, or no code.
    public static func code(from callback: URL, state: String) -> String? {
        guard callback.scheme == "https", callback.host() == callbackHost,
            callback.path(percentEncoded: false) == callbackPath,
            let fragment = callback.fragment(percentEncoded: true)
        else { return nil }
        var parts = URLComponents()
        parts.query = fragment
        guard let items = parts.queryItems, items.count == 2,
            items.first(where: { $0.name == "state" })?.value == state,
            let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty
        else { return nil }
        return code
    }

    /// The POST that trades a code and its verifier for the token. It carries no token header.
    public static func exchangeRequest(site: URL, code: String, codeVerifier: String) -> URLRequest {
        var request = URLRequest(url: site.appending(path: "api/v1/app-sign-in/exchange"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(["code": code, "code_verifier": codeVerifier])
        return request
    }

    /// The token in the exchange's reply: a 200 with `{ "token": … }`. Anything else, a redirect
    /// included, gives nil.
    public static func token(fromExchangeReply data: Data, response: HTTPURLResponse) -> String? {
        struct Reply: Decodable { let token: String }
        guard response.statusCode == 200, let reply = try? JSONDecoder().decode(Reply.self, from: data),
            !reply.token.isEmpty
        else { return nil }
        return reply.token
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
