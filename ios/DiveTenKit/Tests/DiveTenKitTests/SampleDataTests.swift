import Foundation
import Testing

@testable import DiveTenKit

/// The copies the app bundles: `ios/DiveTen/SampleData/`.
private let bundledFolder = URL(filePath: #filePath)
    .deletingLastPathComponent()  // DiveTenKitTests
    .deletingLastPathComponent()  // Tests
    .deletingLastPathComponent()  // DiveTenKit
    .deletingLastPathComponent()  // ios
    .appending(path: "DiveTen/SampleData")

/// One request of each route the client sends.
private let routes: [Route] = [
    .info, .meets, .meet("s"), .event("s", 1), .entry("s", 1, 2), .calendar, .searchAthletes("le"),
    .latest(["a"]), .athlete("a"), .clubs, .club("c"),
]

@Suite struct SampleDataTests {
    @Test func everyRouteHasASampleFile() {
        let names = routes.map { SampleData.fileName(for: "/" + $0.path) }
        #expect(
            names == [
                "info.json", "meets.json", "meet.json", "event.json", "entry.json", "calendar.json",
                "athletes-search.json", "athletes-latest.json", "athlete.json", "clubs.json", "club.json",
            ])
        #expect(Set(names.compactMap { $0 }) == Set(SampleData.fileNames))
        #expect(SampleData.fileName(for: "/api/v1/unknown") == nil)
        #expect(SampleData.fileName(for: "/other/v1/meets") == nil)
    }

    /// The app's copies are the API fixtures, byte for byte, and nothing else.
    @Test func bundledCopiesMatchTheFixtures() throws {
        let names = try FileManager.default.contentsOfDirectory(atPath: bundledFolder.path(percentEncoded: false))
            .filter { !$0.hasPrefix(".") }
            .sorted()
        #expect(names == SampleData.fileNames.sorted())
        for name in SampleData.fileNames {
            #expect(try Data(contentsOf: bundledFolder.appending(path: name)) == Fixture.data(name), "\(name)")
        }
    }

    /// Each call the screens make decodes its sample reply; an unknown path gets a 404.
    @Test func everyCallGetsASampleReply() async throws {
        let transport = SampleData.transport { try Fixture.data($0) }
        let client = APIClient(
            baseURL: URL(string: "https://diveten.i-den.click")!, token: "sample-data", transport: transport)
        #expect(try await client.info().signedInAs == "parent@example.com")
        #expect(try await client.meets().value.meets.count == 3)
        #expect(try await client.meet(slug: "s").value.meet.name == "Rencontre Test 2026")
        #expect(try await client.event(meet: "s", ordinal: 1).value.entries[0].divers[0].name == "EXEMPLE, Alice")
        #expect(try await client.entry(meet: "s", event: 1, entry: 1).value.dives.count == 3)
        #expect(try await client.calendar().value.entries.count == 3)
        #expect(try await client.searchAthletes("le").value.athletes.count == 2)
        #expect(try await client.latestResults(for: ["00000000-0000-4000-8000-000000000001"]).value.results.count == 2)
        #expect(try await client.athlete(id: "a").value.results.count == 2)
        #expect(try await client.clubs().value.clubs.count == 2)
        #expect(try await client.club(id: "c").value.athletes.count == 3)
        let (_, missing) = try await transport.send(URLRequest(url: URL(string: "https://diveten.i-den.click/api/v1/nope")!))
        #expect(missing.statusCode == 404)
    }
}
