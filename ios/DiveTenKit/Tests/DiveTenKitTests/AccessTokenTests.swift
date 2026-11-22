import Foundation
import Testing

@testable import DiveTenKit

@Suite struct AccessTokenTests {
    private let state = String(repeating: "0123456789abcdef", count: 4)

    private func callback(_ query: String, scheme: String = "diveten", host: String = "signed-in") -> URL {
        URL(string: "\(scheme)://\(host)?\(query)")!
    }

    @Test func constants() {
        #expect(AccessToken.header == "cf-access-token")
        #expect(AccessToken.callbackScheme == "diveten")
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

    @Test func signInURLCarriesTheState() {
        let site = URL(string: "https://diveten.com")!
        #expect(
            AccessToken.signInURL(site: site, state: state).absoluteString
                == "https://diveten.com/api/v1/app-sign-in?state=\(state)")
    }

    @Test func callbackWithTheSentStateGivesTheToken() {
        let url = callback("state=\(state)&token=jwt-value")
        #expect(AccessToken.from(callback: url, state: state) == "jwt-value")
    }

    @Test func callbackWithAnotherOrNoStateGivesNil() {
        let other = String(repeating: "f", count: 64)
        #expect(AccessToken.from(callback: callback("state=\(other)&token=jwt-value"), state: state) == nil)
        #expect(AccessToken.from(callback: callback("token=jwt-value"), state: state) == nil)
    }

    @Test func callbackWithoutATokenGivesNil() {
        #expect(AccessToken.from(callback: callback("state=\(state)"), state: state) == nil)
        #expect(AccessToken.from(callback: callback("state=\(state)&token="), state: state) == nil)
    }

    @Test func otherURLsGiveNil() {
        let query = "state=\(state)&token=jwt-value"
        for host in ["diveten.com", "diveten.i-den.click"] {
            let web = callback(query, scheme: "https", host: host)
            #expect(AccessToken.from(callback: web, state: state) == nil)
        }
        #expect(AccessToken.from(callback: callback(query, host: "elsewhere"), state: state) == nil)
    }
}
