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
    .info, .meets, .meet("s"), .event("s", 1), .entry("s", 1, 2), .calendar, .searchAthletes("le"), .diverIndex,
    .latest(["a"]), .athlete("a"), .personalBests("a"), .place("a", "s", 1, 2), .compare("a", "b"), .clubs, .club("c"),
    .rankings(season: nil), .dive("103B", athletes: ["a"]),
]

/// The meets, athletes and clubs a walk of the bundled replies has seen and opened. Every reply that
/// shows a row, and the row's own page, must give it the same name, and a club the same code.
private struct SampleWorld {
    enum Kind: Hashable { case meet, athlete, club }

    struct Row: Hashable {
        let kind: Kind
        let id: String

        /// The row's page, as the client asks it.
        var path: String {
            switch kind {
            case .meet: "/" + Route.meet(id).path
            case .athlete: "/" + Route.athlete(id).path
            case .club: "/" + Route.club(id).path
            }
        }
    }

    private(set) var opened: Set<Row> = []
    private var names: [Row: String] = [:]
    private var codes: [String: String] = [:]
    private var queue: [Row] = []

    /// A reply shows this row, with its name when the reply has one.
    mutating func see(_ kind: Kind, _ id: String, _ name: String?) {
        let row = Row(kind: kind, id: id)
        if let name {
            if let known = names[row] {
                #expect(known == name, "\(kind) \(id): \(known) and \(name)")
            } else {
                names[row] = name
            }
        }
        if !opened.contains(row), !queue.contains(row) { queue.append(row) }
    }

    /// A reply shows this club id next to this club code.
    mutating func see(club id: String?, code: String?) {
        guard let id else { return }
        if let code {
            if let known = codes[id] {
                #expect(known == code, "club \(id): \(known) and \(code)")
            } else {
                codes[id] = code
            }
        }
        see(.club, id, nil)
    }

    mutating func see(_ result: AthleteResult) {
        see(.meet, result.meet.slug, result.meet.name)
        see(club: result.entry.clubId, code: result.entry.club)
    }

    mutating func see(_ entry: EntryItem) {
        for diver in entry.divers { see(.athlete, diver.id, diver.name) }
        see(club: entry.clubId, code: entry.club)
    }

    /// The next row to open; each row once.
    mutating func next() -> Row? {
        guard !queue.isEmpty else { return nil }
        let row = queue.removeFirst()
        opened.insert(row)
        return row
    }

    /// The page opened for `row` is the page of `id`, named `name`.
    mutating func check(_ row: Row, id: String, name: String) {
        #expect(id == row.id, "\(row.kind) \(row.id) opened the page of \(id)")
        see(row.kind, row.id, name)
    }
}

@Suite struct SampleDataTests {
    @Test func everyRouteHasASampleFile() {
        let names = routes.map { SampleData.fileName(for: "/" + $0.path) }
        #expect(
            names == [
                "info.json", "meets.json", "meet.json", "event.json", "entry.json", "calendar.json",
                "athletes-search.json", "athletes-index.json", "athletes-latest.json", "athlete.json",
                "athlete-bests.json", "athlete-place.json", "compare.json", "clubs.json", "club.json",
                "rankings.json", "dive.json",
            ])
        #expect(Set(names.compactMap { $0 }) == Set(SampleData.fileNames))
        #expect(SampleData.fileName(for: "/api/v1/unknown") == nil)
        #expect(SampleData.fileName(for: "/other/v1/meets") == nil)
    }

    @Test func appFilesByPath() {
        #expect(SampleData.appFileName(for: "/api/v1/meets/s/events/4") == "event-s-4.json")
        #expect(SampleData.appFileName(for: "/api/v1/meets/s/events/4/entries/5") == nil)
        #expect(SampleData.appFileName(for: "/api/v1/meets/s") == "meet-s.json")
        #expect(SampleData.appFileName(for: "/api/v1/athletes/latest") == "athletes-latest-all.json")
        #expect(SampleData.appFileName(for: "/api/v1/athletes/index") == nil)
        #expect(SampleData.appFileName(for: "/api/v1/athletes/a/personal-bests") == "athlete-bests-a.json")
        #expect(SampleData.appFileName(for: "/api/v1/athletes/a/compare/b") == "compare-a-b.json")
    }

    /// The app bundles every route's file, byte for byte the API fixture of the same name.
    @Test func bundledCopiesMatchTheFixtures() throws {
        for name in SampleData.fileNames {
            #expect(try Data(contentsOf: bundledFolder.appending(path: name)) == Fixture.data(name), "\(name)")
        }
    }

    /// Each call the screens make decodes its sample reply; an unknown path gets a 404.
    @Test func everyCallGetsASampleReply() async throws {
        let transport = SampleData.transport { try Fixture.data($0) }
        let client = APIClient(
            baseURL: URL(string: "https://diveten.com")!, token: "sample-data", transport: transport)
        #expect(try await client.info().signedInAs == "parent@example.com")
        #expect(try await client.meets().value.meets.count == 3)
        #expect(try await client.meet(slug: "s").value.meet.name == "Omnium de Sainte-Ondine 2026")
        #expect(try await client.event(meet: "s", ordinal: 1).value.entries[0].divers[0].name == "COURVILLE, Alice")
        #expect(try await client.entry(meet: "s", event: 1, entry: 1).value.dives.count == 3)
        #expect(try await client.calendar().value.entries.count == 3)
        #expect(try await client.searchAthletes("le").value.reply.athletes.count == 2)
        let (indexData, indexResponse) = try await transport.send(
            URLRequest(url: URL(string: "https://diveten.com/api/v1/athletes/index")!))
        #expect(indexResponse.statusCode == 200)
        #expect(try DiveTenJSON.decoder.decode(DiverIndex.self, from: indexData).divers.count == 4)
        #expect(try await client.latestResults(for: ["00000000-0000-4000-8000-000000000001"]).value.results.count == 2)
        #expect(try await client.athlete(id: "a").value.results.count == 2)
        #expect(try await client.clubs().value.clubs.count == 2)
        #expect(try await client.club(id: "c").value.athletes.count == 3)
        #expect(try await client.rankings(season: nil).value.lists.count == 1)
        let (_, missing) = try await transport.send(URLRequest(url: URL(string: "https://diveten.com/api/v1/nope")!))
        #expect(missing.statusCode == 404)
    }

    /// Every meet, athlete and club that a bundled reply shows opens a page, decoded by the client's
    /// models, that names that same row; following each diver lists that diver with the result their
    /// page lists first; every bundled file is a route's file or the app's file for a path the walk
    /// asked.
    @Test func everySampleRowOpensItsOwnPage() async throws {
        let transport = SampleData.transport { try Data(contentsOf: bundledFolder.appending(path: $0)) }
        let client = APIClient(
            baseURL: URL(string: "https://diveten.com")!, token: "sample-data", transport: transport)
        var world = SampleWorld()
        var eventPaths: [String] = []
        var bestsPaths: [String] = []
        var divePaths: [String] = []
        for meet in try await client.meets().value.meets { world.see(.meet, meet.slug, meet.name) }
        for athlete in try await client.searchAthletes("le").value.reply.athletes {
            world.see(.athlete, athlete.id, athlete.name)
        }
        for club in try await client.clubs().value.clubs { world.see(.club, club.id, club.name) }
        let followed = try await client.latestResults(for: ["00000000-0000-4000-8000-000000000001"]).value
        for item in followed.results {
            world.see(.athlete, item.athlete.id, item.athlete.name)
            world.see(item.result)
        }

        while let row = world.next() {
            switch row.kind {
            case .meet:
                let reply = try await client.meet(slug: row.id).value
                world.check(row, id: reply.meet.slug, name: reply.meet.name)
                for event in reply.events {
                    eventPaths.append("/" + Route.event(row.id, event.ordinal).path)
                    let entries = try await client.event(meet: row.id, ordinal: event.ordinal).value.entries
                    for entry in entries {
                        world.see(entry)
                        let shown = try await client.entry(meet: row.id, event: event.ordinal, entry: entry.ordinal)
                        world.see(shown.value.entry)
                        for dive in shown.value.dives {
                            divePaths.append("/" + Route.dive(dive.code, athletes: []).path)
                            #expect(try await client.dive(code: dive.code, athletes: []).value.code == dive.code)
                        }
                    }
                }
            case .athlete:
                let reply = try await client.athlete(id: row.id).value
                world.check(row, id: reply.athlete.id, name: reply.athlete.name)
                for result in reply.results { world.see(result) }
                bestsPaths.append("/" + Route.personalBests(row.id).path)
                let periods = try await client.personalBests(id: row.id).value.periods
                #expect(periods.first.map { $0.year == nil } == true, "\(row.id) has no all-time period first")
                // Following this diver lists them once, with their newest result: the one their page
                // lists first (`worker/app/data.ts:411-417`). The app shows only followed divers' rows.
                let newest = try #require(reply.results.first, "\(row.id) has no result")
                let following = try await client.latestResults(for: [row.id]).value.results
                    .filter { $0.athlete.id == row.id }
                #expect(following.count == 1, "following \(row.id) shows \(following.count) rows")
                for item in following {
                    world.see(.athlete, item.athlete.id, item.athlete.name)
                    #expect(item.result == newest, "following \(row.id) shows another result than its page's first")
                }
            case .club:
                let reply = try await client.club(id: row.id).value
                world.check(row, id: reply.club.id, name: reply.club.name)
                world.see(club: row.id, code: reply.club.code)
                for athlete in reply.athletes {
                    world.see(.athlete, athlete.id, athlete.name)
                    world.see(.meet, athlete.latestMeet.slug, athlete.latestMeet.name)
                }
                for meet in reply.meets { world.see(.meet, meet.slug, meet.name) }
            }
        }

        let counts = Dictionary(grouping: world.opened, by: \.kind).mapValues(\.count)
        #expect(counts == [.meet: 3, .athlete: 4, .club: 2])
        var comparePaths: [String] = []
        let divers = world.opened.filter { $0.kind == .athlete }.map(\.id)
        for first in divers {
            for second in divers where second != first {
                comparePaths.append("/" + Route.compare(first, second).path)
                let reply = try await client.compare(id: first, with: second).value
                #expect(reply.athletes.map(\.id) == [first, second], "comparing \(first) and \(second)")
            }
        }
        let asked = world.opened.map(\.path) + eventPaths + bestsPaths + comparePaths + divePaths
            + ["/" + Route.latest(["a"]).path]
        let appFiles = Set(asked.compactMap { SampleData.appFileName(for: $0) })
        let bundled = try FileManager.default.contentsOfDirectory(atPath: bundledFolder.path(percentEncoded: false))
            .filter { !$0.hasPrefix(".") }
        let extra = Set(bundled).subtracting(SampleData.fileNames)
        #expect(extra.isSubset(of: appFiles), "not the app's file of an asked path: \(extra.subtracting(appFiles).sorted())")
    }

    /// The events with their own sample file list the same entries as their divers' pages.
    @Test func eventFilesMatchTheirDivers() async throws {
        let slugB = String(repeating: "b0a2", count: 16)
        let slugC = String(repeating: "c3d4", count: 16)
        #expect(
            try Data(contentsOf: bundledFolder.appending(path: "event-\(slugB)-4.json"))
                == Fixture.data("event-standings.json"))
        let bundled = try FileManager.default.contentsOfDirectory(atPath: bundledFolder.path(percentEncoded: false))
        let eventFiles = bundled.filter { $0.hasPrefix("event-") }.sorted()
        #expect(eventFiles == ["event-\(slugB)-4.json", "event-\(slugC)-1.json"])

        let transport = SampleData.transport { try Data(contentsOf: bundledFolder.appending(path: $0)) }
        let client = APIClient(
            baseURL: URL(string: "https://diveten.com")!, token: "sample-data", transport: transport)
        for file in eventFiles {
            let stem = String(file.dropFirst("event-".count).dropLast(".json".count))
            let cut = try #require(stem.lastIndex(of: "-"))
            let slug = String(stem[..<cut])
            let ordinal = try #require(Int(stem[stem.index(after: cut)...]))
            let reply = try DiveTenJSON.decoder.decode(
                EventReply.self, from: Data(contentsOf: bundledFolder.appending(path: file)))
            for entry in reply.entries {
                for diver in entry.divers {
                    let athlete = try await client.athlete(id: diver.id).value
                    let found = try #require(
                        athlete.results.first { $0.meet.slug == slug && $0.event.ordinal == ordinal },
                        "\(file): \(diver.name) has no such result")
                    #expect(found.entry.ordinal == entry.ordinal, "\(file) \(diver.name)")
                    #expect(found.entry.rank == entry.rank, "\(file) \(diver.name)")
                    #expect(found.entry.total == entry.total, "\(file) \(diver.name)")
                    #expect(found.entry.status == entry.status, "\(file) \(diver.name)")
                    #expect(found.entry.club == entry.club, "\(file) \(diver.name)")
                    #expect(found.entry.clubId == entry.clubId, "\(file) \(diver.name)")
                    #expect(found.entry.hasDives == entry.hasDives, "\(file) \(diver.name)")
                }
            }
        }
    }
}
