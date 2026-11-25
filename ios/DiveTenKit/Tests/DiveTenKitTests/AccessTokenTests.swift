import Foundation
import Testing

@testable import DiveTenKit

@Suite struct AccessTokenTests {
    private let state = String(repeating: "0123456789abcdef", count: 4)
    private let base64URLAlphabet = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")

    private func callback(
        fragment: String, scheme: String = "https", host: String = "diveten.com",
        path: String = "/api/v1/app-sign-in/callback", query: String = ""
    ) -> URL {
        URL(string: "\(scheme)://\(host)\(path)\(query)#\(fragment)")!
    }

    @Test func constants() {
        #expect(AccessToken.header == "cf-access-token")
        #expect(AccessToken.callbackHost == "diveten.com")
        #expect(AccessToken.callbackPath == "/api/v1/app-sign-in/callback")
    }

    @Test func newStateIs64LowerCaseHexDigits() {
        let first = AccessToken.newState()
        let second = AccessToken.newState()
        for made in [first, second] {
            #expect(made.count == 64)
            #expect(made.allSatisfy { "0123456789abcdef".contains($0) })
        }
        #expect(first != second)
    }

    @Test func verifierIs43Base64URLCharacters() {
        let first = AccessToken.newCodeVerifier()
        let second = AccessToken.newCodeVerifier()
        for made in [first, second] {
            #expect(made.count == 43)
            #expect(made.allSatisfy { base64URLAlphabet.contains($0) })
        }
        #expect(first != second)
    }

    @Test func challengeMatchesRFC7636AppendixB() {
        #expect(
            AccessToken.codeChallenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
                == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test func signInURLCarriesStateAndChallenge() {
        let site = URL(string: "https://diveten.com")!
        #expect(
            AccessToken.signInURL(site: site, state: state, codeChallenge: "challenge").absoluteString
                == "https://diveten.com/api/v1/app-sign-in/start?state=\(state)&code_challenge=challenge&code_challenge_method=S256"
        )
    }

    @Test func matchingCallbackGivesTheCode() {
        #expect(AccessToken.code(from: callback(fragment: "code=one-time&state=\(state)"), state: state) == "one-time")
        #expect(AccessToken.code(from: callback(fragment: "state=\(state)&code=one-time"), state: state) == "one-time")
    }

    @Test func wrongStateHostPathOrSchemeGivesNil() {
        let other = String(repeating: "f", count: 64)
        #expect(AccessToken.code(from: callback(fragment: "code=c&state=\(other)"), state: state) == nil)
        #expect(
            AccessToken.code(
                from: callback(fragment: "code=c&state=\(state)", host: "diveten.i-den.click"), state: state) == nil)
        #expect(
            AccessToken.code(from: callback(fragment: "code=c&state=\(state)", host: "example.com"), state: state)
                == nil)
        #expect(
            AccessToken.code(
                from: callback(fragment: "code=c&state=\(state)", path: "/api/v1/app-sign-in"), state: state) == nil)
        #expect(
            AccessToken.code(from: callback(fragment: "code=c&state=\(state)", scheme: "http"), state: state) == nil)
    }

    @Test func legacyTokenCallbackGivesNil() {
        let legacy = URL(string: "diveten://signed-in?state=\(state)&token=jwt-value")!
        #expect(AccessToken.code(from: legacy, state: state) == nil)
    }

    @Test func codeInTheQueryOrMissingGivesNil() {
        let inQuery = URL(string: "https://diveten.com/api/v1/app-sign-in/callback?code=c&state=\(state)")!
        #expect(AccessToken.code(from: inQuery, state: state) == nil)
        #expect(AccessToken.code(from: callback(fragment: "state=\(state)"), state: state) == nil)
        #expect(AccessToken.code(from: callback(fragment: "code=&state=\(state)"), state: state) == nil)
        #expect(AccessToken.code(from: callback(fragment: "code=c&state=\(state)&extra=1"), state: state) == nil)
    }

    @Test func exchangeRequestCarriesCodeAndVerifierOnly() throws {
        let site = URL(string: "https://diveten.com")!
        let request = AccessToken.exchangeRequest(site: site, code: "the-code", codeVerifier: "the-verifier")
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://diveten.com/api/v1/app-sign-in/exchange")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(request.value(forHTTPHeaderField: AccessToken.header) == nil)
        let body = try JSONDecoder().decode([String: String].self, from: try #require(request.httpBody))
        #expect(body == ["code": "the-code", "code_verifier": "the-verifier"])
    }

    private func reply(_ status: Int, _ body: String) -> (Data, HTTPURLResponse) {
        let url = URL(string: "https://diveten.com/api/v1/app-sign-in/exchange")!
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
        return (Data(body.utf8), response)
    }

    @Test func exchangeReplyGivesTheTokenOnlyOn200() {
        let ok = reply(200, #"{"token":"abc"}"#)
        #expect(AccessToken.token(fromExchangeReply: ok.0, response: ok.1) == "abc")
        let redirect = reply(302, #"{"token":"abc"}"#)
        #expect(AccessToken.token(fromExchangeReply: redirect.0, response: redirect.1) == nil)
        let refused = reply(400, #"{"error":"invalid_grant"}"#)
        #expect(AccessToken.token(fromExchangeReply: refused.0, response: refused.1) == nil)
        let empty = reply(200, "{}")
        #expect(AccessToken.token(fromExchangeReply: empty.0, response: empty.1) == nil)
    }
}
