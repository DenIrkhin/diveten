import Foundation

public enum AccessToken {
    public static let cookieName = "CF_Authorization"
    public static let header = "cf-access-token"

    /// The value of the first `CF_Authorization` cookie that belongs to `host` and has not expired.
    public static func from(cookies: [HTTPCookie], host: String, now: Date = Date()) -> String? {
        cookies.first { cookie in
            guard cookie.name == cookieName else { return false }
            if let expires = cookie.expiresDate, expires <= now { return false }
            return matches(domain: cookie.domain, host: host)
        }?.value
    }

    private static func matches(domain: String, host: String) -> Bool {
        let domain = domain.lowercased()
        let host = host.lowercased()
        if domain == host { return true }
        guard domain.hasPrefix(".") else { return false }
        let bare = String(domain.dropFirst())
        return host == bare || host.hasSuffix(domain)
    }
}
