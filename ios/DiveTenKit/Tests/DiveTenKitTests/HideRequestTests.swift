import Foundation
import Testing

@testable import DiveTenKit

private let id = "00000000-0000-4000-8000-000000000001"

private func client(_ status: Int, _ body: String, _ recorder: Recorder = Recorder()) -> APIClient {
    let transport = StubTransport { request in
        recorder.add(request)
        return try SampleData.reply(request.url!, status: status, body: Data(body.utf8))
    }
    return APIClient(baseURL: URL(string: "https://diveten.com")!, token: "test-token", transport: transport)
}

@Suite struct HideRequestTests {
    @Test(arguments: [false, true])
    func postsTheChoiceWithTheToken(removeSignIn: Bool) async throws {
        let recorder = Recorder()
        let answer = try await client(201, #"{"status":"received"}"#, recorder)
            .requestHide(athlete: id, removeSignIn: removeSignIn)
        #expect(answer == .received)
        let request = try #require(recorder.requests.first)
        #expect(recorder.requests.count == 1)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://diveten.com/api/v1/athletes/\(id)/hide-request")
        #expect(request.value(forHTTPHeaderField: "cf-access-token") == "test-token")
        #expect(request.value(forHTTPHeaderField: "content-type") == "application/json")
        let sent = try JSONDecoder().decode([String: Bool].self, from: #require(request.httpBody))
        #expect(sent == ["removeSignIn": removeSignIn])
    }

    @Test func aSecondRequestIsAlreadyAsked() async throws {
        let answer = try await client(200, #"{"status":"already"}"#).requestHide(athlete: id, removeSignIn: false)
        #expect(answer == .already)
    }

    @Test func aServerWithoutTheRouteSaysSoInsteadOfFailing() async throws {
        let answer = try await client(405, #"{"error":"method_not_allowed"}"#)
            .requestHide(athlete: id, removeSignIn: false)
        #expect(answer == .unavailable)
    }

    @Test(arguments: [
        (401, APIError.signInNeeded), (404, APIError.notFound), (500, APIError.server(500)),
    ])
    func otherRefusalsAreErrors(status: Int, expected: APIError) async {
        await #expect(throws: expected) {
            _ = try await client(status, #"{"error":"x"}"#).requestHide(athlete: id, removeSignIn: false)
        }
    }
}
