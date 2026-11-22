import Foundation
import Testing

@testable import DiveTenKit

private let base = URL(string: "https://diveten.com")!
/// 2026-11-15T12:00:00Z, the fixture's `generatedAt`.
private let generated = Date(timeIntervalSince1970: 1_794_744_000)
private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

private func ok(_ request: URLRequest, _ status: Int = 200) -> HTTPURLResponse {
    HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
}

private func stub(
    _ recorder: Recorder, _ answer: @escaping @Sendable (URLRequest) throws -> (Data, HTTPURLResponse)
) -> StubTransport {
    StubTransport { request in
        recorder.add(request)
        return try answer(request)
    }
}

private func listTransport(_ recorder: Recorder = Recorder()) -> StubTransport {
    stub(recorder) { (try Fixture.data("athletes-index.json"), ok($0)) }
}

private let offline = StubTransport { _ in throw URLError(.notConnectedToInternet) }

private func indexFile() -> URL {
    FileManager.default.temporaryDirectory.appending(path: "diveten-index-\(UUID().uuidString)/diver-index.json")
}

private func client(_ transport: StubTransport, _ diverIndex: DiverIndexStore?, store: OfflineStore? = nil) -> APIClient {
    APIClient(baseURL: base, token: "test-token", transport: transport, store: store, diverIndex: diverIndex)
}

/// A list of `count` made-up divers, each with the alias "DIVER, NNN".
private func syntheticList(_ count: Int) throws -> DiverIndex {
    let divers = (1...count).map { #"["id-\#($0)","DIVER, \#($0)",null,["DIVER, \#(String(format: "%03d", $0))"]]"# }
    let json = #"{"generatedAt":"2026-11-15T12:00:00.000Z","divers":[\#(divers.joined(separator: ","))]}"#
    return try DiveTenJSON.decoder.decode(DiverIndex.self, from: Data(json.utf8))
}

@Suite struct DiverIndexTests {
    @Test func searchMatchesAliases() throws {
        let index = try Fixture.decode(DiverIndex.self, "athletes-index.json")
        #expect(index.search("chloé").athletes.map(\.name) == ["VERVILLE, Chloé"])
        #expect(index.search("CHLOE").athletes.map(\.name) == ["VERVILLE, Chloé"])
        let le = index.search("le")
        #expect(le.athletes.map(\.name) == ["COURVILLE, Alice", "VERVILLE, Chloé"])
        #expect(le.athletes.map(\.club) == ["CAVH", "PLPM"])
        #expect(le.hasMore == false)
        let one = index.search("l")
        #expect(one.athletes.isEmpty)
        #expect(one.hasMore == false)
    }

    @Test func searchStopsAtFifty() throws {
        let fiftyOne = try syntheticList(51).search("diver")
        #expect(fiftyOne.athletes.count == 50)
        #expect(fiftyOne.athletes.first?.name == "DIVER, 1")
        #expect(fiftyOne.athletes.last?.name == "DIVER, 50")
        #expect(fiftyOne.hasMore == true)
        let fifty = try syntheticList(50).search("diver")
        #expect(fifty.athletes.count == 50)
        #expect(fifty.hasMore == false)
    }

    @Test func offlineSearchReadsTheSavedList() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let store = DiverIndexStore(file: file)
        try store.save(Fixture.data("athletes-index.json"))
        let timedOut = StubTransport { _ in throw URLError(.timedOut) }
        for transport in [offline, timedOut] {
            let found = try await client(transport, store).searchAthletes("le")
            #expect(found.value.offline == .list(generatedAt: generated))
            #expect(found.value.reply.athletes.map(\.name) == ["COURVILLE, Alice", "VERVILLE, Chloé"])
            #expect(found.saved == nil)
        }
    }

    @Test func offlineSearchReadsAListSavedThroughTheOldHost() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let store = DiverIndexStore(file: file, now: { t0 })
        let recorder = Recorder()
        await APIClient(
            baseURL: URL(string: "https://diveten.i-den.click")!, token: "test-token",
            transport: listTransport(recorder), diverIndex: store
        ).refreshDiverIndex()
        #expect(recorder.requests.count == 1)
        #expect(recorder.requests[0].url?.absoluteString == "https://diveten.i-den.click/api/v1/athletes/index")

        let found = try await client(offline, store).searchAthletes("le")
        #expect(found.value.offline == .list(generatedAt: generated))
        #expect(found.value.reply.athletes.map(\.name) == ["COURVILLE, Alice", "VERVILLE, Chloé"])
    }

    @Test func offlineSearchWithoutListSaysSo() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let store = DiverIndexStore(file: file)
        let none = try await client(offline, store).searchAthletes("le")
        #expect(none.value.offline == .noList)
        #expect(none.value.reply.athletes.isEmpty)
        #expect(none.value.reply.hasMore == false)

        await #expect(throws: APIError.offline) { try await client(offline, nil).searchAthletes("le") }

        try store.save(Data("{}".utf8))
        let broken = try await client(offline, store).searchAthletes("le")
        #expect(broken.value.offline == .noList)
    }

    @Test func oneLetterSendsNoRequest() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let recorder = Recorder()
        let found = try await client(listTransport(recorder), DiverIndexStore(file: file)).searchAthletes("l")
        #expect(found.value.reply.athletes.isEmpty)
        #expect(found.value.offline == nil)
        #expect(recorder.requests.isEmpty)
    }

    @Test func onlineSearchSavesNothing() async throws {
        let file = indexFile()
        let folder = FileManager.default.temporaryDirectory.appending(path: "diveten-replies-\(UUID().uuidString)")
        defer {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: folder)
        }
        let recorder = Recorder()
        let replies = OfflineStore(folder: folder)
        let store = DiverIndexStore(file: file)
        let transport = stub(recorder) { (try Fixture.data("athletes-search.json"), ok($0)) }
        let found = try await client(transport, store, store: replies).searchAthletes("le")
        #expect(found.value.reply.athletes.count == 2)
        #expect(found.value.offline == nil)
        #expect(replies.load(for: Route.searchAthletes("le").key) == nil)
        #expect(!FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)))
        #expect(store.load() == nil)
    }

    @Test func refreshWithNoListSendsOneRequest() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let recorder = Recorder()
        let store = DiverIndexStore(file: file, now: { t0 })
        await client(listTransport(recorder), store).refreshDiverIndex()
        #expect(recorder.requests.count == 1)
        #expect(recorder.requests[0].url?.path() == "/api/v1/athletes/index")
        let saved = try #require(store.load())
        #expect(saved.index.divers.count == 4)
        #expect(saved.generatedAt == generated)
        #expect(abs(saved.savedAt.timeIntervalSince(t0)) < 0.001)
    }

    @Test func refreshWithAListOneHourOldSendsNothing() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        try DiverIndexStore(file: file, now: { t0 }).save(Fixture.data("athletes-index.json"))
        let recorder = Recorder()
        let later = DiverIndexStore(file: file, now: { t0 + 3600 })
        await client(listTransport(recorder), later).refreshDiverIndex()
        #expect(recorder.requests.isEmpty)
    }

    @Test func refreshWithAListTwentyFiveHoursOldSendsOneRequest() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        try DiverIndexStore(file: file, now: { t0 }).save(Fixture.data("athletes-index.json"))
        let recorder = Recorder()
        let later = DiverIndexStore(file: file, now: { t0 + 25 * 3600 })
        await client(listTransport(recorder), later).refreshDiverIndex()
        #expect(recorder.requests.count == 1)
        let savedAt = try #require(later.load()?.savedAt)
        #expect(abs(savedAt.timeIntervalSince(t0 + 25 * 3600)) < 0.001)
    }

    @Test func refreshWithAListDatedInTheFutureSendsOneRequest() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        try DiverIndexStore(file: file, now: { t0 + 3600 }).save(Fixture.data("athletes-index.json"))
        let recorder = Recorder()
        let earlier = DiverIndexStore(file: file, now: { t0 })
        await client(listTransport(recorder), earlier).refreshDiverIndex()
        #expect(recorder.requests.count == 1)
    }

    @Test func failedRefreshKeepsTheList() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        try DiverIndexStore(file: file, now: { t0 }).save(Fixture.data("athletes-index.json"))
        let kept = try Data(contentsOf: file)
        let later = DiverIndexStore(file: file, now: { t0 + 25 * 3600 })
        let answers: [@Sendable (URLRequest) throws -> (Data, HTTPURLResponse)] = [
            { _ in throw URLError(.notConnectedToInternet) },
            { (Data(), ok($0, 500)) },
            { (Data(), ok($0, 401)) },
        ]
        for answer in answers {
            let recorder = Recorder()
            await client(stub(recorder, answer), later).refreshDiverIndex()
            #expect(recorder.requests.count == 1)
            #expect(try Data(contentsOf: file) == kept)
            let savedAt = try #require(later.load()?.savedAt)
            #expect(abs(savedAt.timeIntervalSince(t0)) < 0.001)
        }
    }

    @Test func undecodableRefreshKeepsTheList() async throws {
        let file = indexFile()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        try DiverIndexStore(file: file, now: { t0 }).save(Fixture.data("athletes-index.json"))
        let kept = try Data(contentsOf: file)
        let later = DiverIndexStore(file: file, now: { t0 + 25 * 3600 })
        for body in ["{}", #"{"generatedAt":"yesterday","divers":[]}"#] {
            let recorder = Recorder()
            await client(stub(recorder) { (Data(body.utf8), ok($0)) }, later).refreshDiverIndex()
            #expect(recorder.requests.count == 1)
            #expect(try Data(contentsOf: file) == kept)
            let savedAt = try #require(later.load()?.savedAt)
            #expect(abs(savedAt.timeIntervalSince(t0)) < 0.001)
        }
    }
}
