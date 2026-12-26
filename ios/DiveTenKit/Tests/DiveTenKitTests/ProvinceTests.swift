import Foundation
import Testing

@testable import DiveTenKit

private let base = URL(string: "https://diveten.com")!

/// One club per province: its id and code are the province's code. `offline` answers nothing.
private func clubsTransport(_ recorder: Recorder, offline: Bool = false) -> StubTransport {
    StubTransport { request in
        recorder.add(request)
        if offline { throw URLError(.notConnectedToInternet) }
        let url = try #require(request.url)
        let code = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value ?? "QC"
        let body = Data(#"{"clubs":[{"id":"\#(code)","code":"\#(code)","name":"Club","athleteCount":1,"meetCount":1}]}"#.utf8)
        return try SampleData.reply(url, status: 200, body: body)
    }
}

@Suite struct ProvinceTests {
    @Test func onlyTheListsOfAnotherProvinceNameIt() {
        #expect(Route.meets.key(in: .qc) == "api/v1/meets")
        #expect(Route.meets.key(in: .on) == "api/v1/meets?province=ON")
        #expect(Route.searchAthletes("le").key(in: .bc) == "api/v1/athletes?q=le&province=BC")
        #expect(Route.athlete("a").key(in: .on) == "api/v1/athletes/a")
    }

    @Test func aSavedListNeverAnswersForAnotherProvince() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "diveten-kit-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = OfflineStore(folder: folder)
        func client(_ province: Province, offline: Bool) -> APIClient {
            APIClient(
                baseURL: base, token: "test-token", province: province,
                transport: clubsTransport(Recorder(), offline: offline), store: store)
        }
        _ = try await client(.qc, offline: false).clubs()

        await #expect(throws: APIError.offline) { try await client(.on, offline: true).clubs() }
        _ = try await client(.on, offline: false).clubs()
        #expect(try await client(.on, offline: true).clubs().value.clubs.map(\.id) == ["ON"])
        #expect(try await client(.qc, offline: true).clubs().value.clubs.map(\.id) == ["QC"])
    }

    @Test func followedClubsAreFoundInTheOtherProvinces() async throws {
        let recorder = Recorder()
        let client = APIClient(
            baseURL: base, token: "test-token", province: .on, transport: clubsTransport(recorder))

        let both = try await client.clubs(holding: ["QC"], in: [.qc, .on, .bc])
        #expect(both.value.clubs.map(\.id) == ["ON", "QC"])
        #expect(recorder.requests.count == 2)

        // Every followed club in the shown province: no other list is asked for.
        _ = try await client.clubs(holding: ["ON"], in: [.qc, .on, .bc])
        #expect(recorder.requests.count == 3)
    }

    @Test func anUnknownOrMissingListOffersQuebec() {
        #expect(Province.offered(nil) == [.qc])
        #expect(Province.offered(["YT"]) == [.qc])
        #expect(Province.offered(["QC", "ON", "YT"]) == [.qc, .on])
        #expect(Province.shown(.on, among: [.qc]) == .qc)
        #expect(Province.shown(.on, among: [.qc, .on]) == .on)
    }
}
