import Foundation
import Synchronization
import Testing

@testable import DiveTenKit

final class Recorder: Sendable {
    private let seen = Mutex<[URLRequest]>([])

    func add(_ request: URLRequest) { seen.withLock { $0.append(request) } }
    var requests: [URLRequest] { seen.withLock { $0 } }
}

private let base = URL(string: "https://diveten.com")!
private let slug = "5ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad1"

private func reply(
    _ status: Int = 200, url: String = "https://diveten.com/api/v1/x",
    headers: [String: String] = [:]
) -> HTTPURLResponse {
    HTTPURLResponse(url: URL(string: url)!, statusCode: status, httpVersion: nil, headerFields: headers)!
}

private func stub(
    _ recorder: Recorder = Recorder(),
    _ answer: @escaping @Sendable (URLRequest) throws -> (Data, HTTPURLResponse)
) -> StubTransport {
    StubTransport { request in
        recorder.add(request)
        return try answer(request)
    }
}

/// Answers every request with a fixture.
private func fixtureTransport(_ name: String, _ recorder: Recorder = Recorder()) -> StubTransport {
    stub(recorder) { _ in (try Fixture.data(name), reply()) }
}

private func client(_ transport: StubTransport, token: String? = "test-token", store: OfflineStore? = nil)
    -> APIClient
{
    APIClient(baseURL: base, token: token, transport: transport, store: store)
}

private func failing(_ transport: StubTransport) async -> APIError? {
    do {
        _ = try await client(transport).meets()
        return nil
    } catch {
        return error as? APIError
    }
}

private func temporaryFolder() -> URL {
    FileManager.default.temporaryDirectory.appending(path: "diveten-kit-\(UUID().uuidString)")
}

@Suite struct APIClientTests {
    @Test func meetsSendsTheTokenAndDecodes() async throws {
        let recorder = Recorder()
        let loaded = try await client(fixtureTransport("meets.json", recorder)).meets()
        #expect(loaded.value.meets.count == 3)
        #expect(loaded.saved == nil)
        let requests = recorder.requests
        #expect(requests.count == 1)
        #expect(requests[0].httpMethod == "GET")
        #expect(requests[0].url?.absoluteString == "https://diveten.com/api/v1/meets")
        #expect(requests[0].value(forHTTPHeaderField: "cf-access-token") == "test-token")
        #expect(requests[0].value(forHTTPHeaderField: "accept") == "application/json")
    }

    @Test func eventAndEntryRoutes() async throws {
        let recorder = Recorder()
        _ = try await client(fixtureTransport("event.json", recorder)).event(meet: slug, ordinal: 1)
        _ = try await client(fixtureTransport("entry.json", recorder)).entry(meet: slug, event: 1, entry: 1)
        let urls = recorder.requests.map { $0.url?.absoluteString }
        #expect(urls[0] == "https://diveten.com/api/v1/meets/\(slug)/events/1")
        #expect(urls[1] == "https://diveten.com/api/v1/meets/\(slug)/events/1/entries/1")
    }

    @Test func otherRoutes() async throws {
        let recorder = Recorder()
        _ = try await client(fixtureTransport("meet.json", recorder)).meet(slug: slug)
        _ = try await client(fixtureTransport("calendar.json", recorder)).calendar()
        _ = try await client(fixtureTransport("athlete.json", recorder)).athlete(id: "id-1")
        _ = try await client(fixtureTransport("clubs.json", recorder)).clubs()
        _ = try await client(fixtureTransport("club.json", recorder)).club(id: "id-2")
        let paths = recorder.requests.map { $0.url?.path() }
        #expect(
            paths == [
                "/api/v1/meets/\(slug)", "/api/v1/calendar", "/api/v1/athletes/id-1", "/api/v1/clubs",
                "/api/v1/clubs/id-2",
            ])
    }

    @Test func searchAndLatest() async throws {
        let recorder = Recorder()
        let search = client(fixtureTransport("athletes-search.json", recorder))
        let found = try await search.searchAthletes("Al Ex")
        #expect(found.value.reply.athletes.count == 2)
        #expect(found.value.offline == nil)
        #expect(recorder.requests[0].url?.absoluteString == "https://diveten.com/api/v1/athletes?q=Al%20Ex")

        let none = try await search.searchAthletes("é")
        #expect(none.value.reply.athletes.isEmpty)
        #expect(none.value.reply.hasMore == false)
        #expect(recorder.requests.count == 1)

        let latest = client(fixtureTransport("athletes-latest.json", recorder))
        _ = try await latest.latestResults(for: ["a", "b"])
        #expect(recorder.requests[1].url?.absoluteString == "https://diveten.com/api/v1/athletes/latest?ids=a,b")
        let empty = try await latest.latestResults(for: [])
        #expect(empty.value.results.isEmpty)
        #expect(empty.value.merged.isEmpty)
        #expect(recorder.requests.count == 2)
    }

    @Test func latestAsksForThirtyIdsAtMost() async throws {
        let recorder = Recorder()
        let ids = (1...40).map { "id\($0)" }
        _ = try await client(fixtureTransport("athletes-latest.json", recorder)).latestResults(for: ids)
        let query = recorder.requests[0].url?.query() ?? ""
        #expect(query == "ids=" + ids.prefix(30).joined(separator: ","))
    }

    @Test func infoChecksTheApiVersion() async throws {
        let ok = try await client(fixtureTransport("info.json")).info()
        #expect(ok.signedInAs == "parent@example.com")

        let newer = stub { _ in (Data(#"{"apiVersion":2,"signedInAs":null}"#.utf8), reply()) }
        await #expect(throws: APIError.incompatible(2)) { try await client(newer).info() }

        let missing = stub { _ in (try Fixture.data("error.json"), reply(404)) }
        await #expect(throws: APIError.server(404)) { try await client(missing).info() }
    }

    @Test func noTokenMeansSignInUnlessOpen() async throws {
        let recorder = Recorder()
        let transport = fixtureTransport("meets.json", recorder)
        await #expect(throws: APIError.signInNeeded) { try await client(transport, token: nil).meets() }
        #expect(recorder.requests.isEmpty)

        _ = try await APIClient(baseURL: base, token: nil, isOpen: true, transport: transport).meets()
        #expect(recorder.requests.count == 1)
        #expect(recorder.requests[0].value(forHTTPHeaderField: "cf-access-token") == nil)
    }

    @Test func aClosedSiteAnswersTheOpenProbeWithSignIn() async {
        let recorder = Recorder()
        let closed = stub(recorder) { _ in
            (
                Data(),
                reply(302, headers: ["Location": "https://i-den.cloudflareaccess.com/cdn-cgi/access/login/x"])
            )
        }
        await #expect(throws: APIError.signInNeeded) { try await client(closed, token: nil).info() }
        #expect(recorder.requests.count == 1)
    }

    @Test func signInFailures() async {
        let login = stub { _ in
            (
                Data(),
                reply(302, headers: ["Location": "https://i-den.cloudflareaccess.com/cdn-cgi/access/login/x"])
            )
        }
        #expect(await failing(login) == .signInNeeded)

        let accessPath = stub { _ in
            (Data(), reply(302, headers: ["Location": "https://diveten.com/cdn-cgi/access/login"]))
        }
        #expect(await failing(accessPath) == .signInNeeded)

        let finalURL = stub { _ in
            (Data("<html></html>".utf8), reply(200, url: "https://i-den.cloudflareaccess.com/login"))
        }
        #expect(await failing(finalURL) == .signInNeeded)

        #expect(await failing(stub { _ in (Data(), reply(401)) }) == .signInNeeded)
        #expect(await failing(stub { _ in (Data(), reply(403)) }) == .signInNeeded)

        let elsewhere = stub { _ in
            (Data(), reply(302, headers: ["Location": "https://example.org/elsewhere"]))
        }
        #expect(await failing(elsewhere) == .server(302))
    }

    @Test func statusFailures() async throws {
        let notFound = stub { _ in (try Fixture.data("error.json"), reply(404)) }
        await #expect(throws: APIError.notFound) { try await client(notFound).meet(slug: slug) }

        #expect(await failing(stub { _ in (Data(), reply(500)) }) == .server(500))

        let empty = stub { _ in (Data("{}".utf8), reply()) }
        let error = await failing(empty)
        guard case .decoding = error else {
            Issue.record("expected a decoding error, got \(String(describing: error))")
            return
        }
    }

    @Test func urlErrors() async {
        #expect(await failing(stub { _ in throw URLError(.notConnectedToInternet) }) == .offline)
        #expect(await failing(stub { _ in throw URLError(.timedOut) }) == .unreachable)
        let cancelled = stub { _ in throw URLError(.cancelled) }
        await #expect(throws: CancellationError.self) { try await client(cancelled).meets() }
    }

    @Test func savedCopyAnswersWhenOffline() async throws {
        let folder = temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let saveTime = Date(timeIntervalSince1970: 1_790_000_000)
        let store = OfflineStore(folder: folder, now: { saveTime })

        let fresh = try await client(fixtureTransport("meets.json"), store: store).meets()
        #expect(fresh.saved == nil)

        let offline = stub { _ in throw URLError(.notConnectedToInternet) }
        let copy = try await client(offline, store: store).meets()
        #expect(copy.value.meets.count == 3)
        #expect(copy.saved?.error == .offline)
        let savedAt = try #require(copy.saved?.savedAt)
        #expect(abs(savedAt.timeIntervalSince(saveTime)) < 0.001)

        let unreachable = stub { _ in throw URLError(.timedOut) }
        #expect(try await client(unreachable, store: store).meets().saved?.error == .unreachable)

        await #expect(throws: APIError.offline) { try await client(offline, store: store).clubs() }
    }

    @Test func savedCopyFromTheOldHostAnswersOnTheNewHost() async throws {
        let folder = temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let saveTime = Date(timeIntervalSince1970: 1_790_000_000)
        let store = OfflineStore(folder: folder, now: { saveTime })
        let recorder = Recorder()
        let old = APIClient(
            baseURL: URL(string: "https://diveten.i-den.click")!, token: "test-token",
            transport: fixtureTransport("meets.json", recorder), store: store)
        _ = try await old.meets()
        #expect(recorder.requests[0].url?.absoluteString == "https://diveten.i-den.click/api/v1/meets")

        let copy = try await client(stub { _ in throw URLError(.notConnectedToInternet) }, store: store).meets()
        #expect(copy.value.meets.count == 3)
        #expect(copy.saved?.error == .offline)
        let savedAt = try #require(copy.saved?.savedAt)
        #expect(abs(savedAt.timeIntervalSince(saveTime)) < 0.001)
    }

    @Test func notFoundRemovesTheSavedCopy() async throws {
        let folder = temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = OfflineStore(folder: folder)
        let key = "api/v1/meets/\(slug)"

        _ = try await client(fixtureTransport("meet.json"), store: store).meet(slug: slug)
        #expect(store.load(for: key) != nil)

        let gone = stub { _ in (try Fixture.data("error.json"), reply(404)) }
        await #expect(throws: APIError.notFound) { try await client(gone, store: store).meet(slug: slug) }
        #expect(store.load(for: key) == nil)
    }

    @Test func infoNeverTouchesTheStore() async throws {
        let folder = temporaryFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = OfflineStore(folder: folder)
        _ = try await client(fixtureTransport("info.json"), store: store).info()
        #expect(store.load(for: "api/v1/info") == nil)
        #expect(FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) == false)

        let offline = stub { _ in throw URLError(.notConnectedToInternet) }
        await #expect(throws: APIError.offline) { try await client(offline, store: store).info() }
    }

    @Test func storeKeysIgnoreTheHost() {
        #expect(Route.meets.key == "api/v1/meets")
        #expect(Route.searchAthletes(" Al Ex ").key == "api/v1/athletes?q=Al%20Ex")
        #expect(Route.latest(["a", "b"]).key == "api/v1/athletes/latest?ids=a,b")
        #expect(
            Route.dive("401C/201B", athletes: ["a", "b"]).key == "api/v1/dives/401C%2F201B?athlete=a&athlete=b")
        #expect(Route.info.timeout == 8)
        #expect(Route.meets.timeout == 15)
    }
}
