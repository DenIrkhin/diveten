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

@Suite struct RequestTests {
    @Test(arguments: [
        ("api/v1/athletes/\(id)/hide-request", true), ("api/v1/sign-in-removal", false),
    ])
    func postsWithTheToken(path: String, hides: Bool) async throws {
        let recorder = Recorder()
        let api = client(201, #"{"status":"received"}"#, recorder)
        let answer = hides ? try await api.requestHide(athlete: id) : try await api.requestSignInRemoval()
        #expect(answer == .received)
        let request = try #require(recorder.requests.first)
        #expect(recorder.requests.count == 1)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://diveten.com/\(path)")
        #expect(request.value(forHTTPHeaderField: "cf-access-token") == "test-token")
        #expect(request.value(forHTTPHeaderField: "content-type") == "application/json")
    }

    @Test func aSecondRequestIsAlreadyAsked() async throws {
        let answer = try await client(200, #"{"status":"already"}"#).requestSignInRemoval()
        #expect(answer == .already)
    }

    @Test func aServerWithoutTheRouteSaysSoInsteadOfFailing() async throws {
        let answer = try await client(405, #"{"error":"method_not_allowed"}"#).requestHide(athlete: id)
        #expect(answer == .unavailable)
    }

    @Test(arguments: [
        (401, APIError.signInNeeded), (404, APIError.notFound), (500, APIError.server(500)),
    ])
    func otherRefusalsAreErrors(status: Int, expected: APIError) async {
        await #expect(throws: expected) {
            _ = try await client(status, #"{"error":"x"}"#).requestHide(athlete: id)
        }
    }
}
