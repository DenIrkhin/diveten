import Foundation
import Testing

@testable import DiveTenKit

private func cookie(
    _ name: String = "CF_Authorization", value: String = "jwt-value", domain: String = "diveten.i-den.click",
    expires: Date? = nil
) -> HTTPCookie {
    var properties: [HTTPCookiePropertyKey: Any] = [
        .name: name, .value: value, .domain: domain, .path: "/",
    ]
    if let expires { properties[.expires] = expires }
    return HTTPCookie(properties: properties)!
}

@Suite struct AccessTokenTests {
    private let host = "diveten.i-den.click"
    private let now = Date(timeIntervalSince1970: 1_790_000_000)

    @Test func constants() {
        #expect(AccessToken.cookieName == "CF_Authorization")
        #expect(AccessToken.header == "cf-access-token")
    }

    @Test func findsTheCookie() {
        #expect(AccessToken.from(cookies: [cookie()], host: host, now: now) == "jwt-value")
    }

    @Test func leadingDotDomainMatches() {
        let dotted = cookie(domain: ".i-den.click")
        #expect(AccessToken.from(cookies: [dotted], host: host, now: now) == "jwt-value")
        let exact = cookie(domain: ".diveten.i-den.click")
        #expect(AccessToken.from(cookies: [exact], host: host, now: now) == "jwt-value")
    }

    @Test func otherCookiesGiveNil() {
        let other = cookie(domain: "example.org")
        let expired = cookie(expires: now.addingTimeInterval(-60))
        let renamed = cookie("session")
        #expect(AccessToken.from(cookies: [other], host: host, now: now) == nil)
        #expect(AccessToken.from(cookies: [expired], host: host, now: now) == nil)
        #expect(AccessToken.from(cookies: [renamed], host: host, now: now) == nil)
        #expect(AccessToken.from(cookies: [], host: host, now: now) == nil)
    }

    @Test func skipsExpiredAndTakesTheNextValid() {
        let expired = cookie(value: "old", expires: now.addingTimeInterval(-60))
        let valid = cookie(value: "new", expires: now.addingTimeInterval(3600))
        #expect(AccessToken.from(cookies: [expired, valid], host: host, now: now) == "new")
    }
}
