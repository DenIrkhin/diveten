import Foundation
import Testing

@testable import DiveTenKit

enum Fixture {
    static let folder = URL(filePath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appending(path: "api/v1/fixtures")

    static func data(_ name: String) throws -> Data {
        try Data(contentsOf: folder.appending(path: name))
    }

    static func names() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))
            .filter { $0.hasSuffix(".json") }
            .sorted()
    }

    static func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
        try DiveTenJSON.decoder.decode(T.self, from: data(name))
    }
}

private func model<T: Decodable>(_ type: T.Type) -> @Sendable (Data) throws -> Void {
    { _ = try DiveTenJSON.decoder.decode(T.self, from: $0) }
}

let modelByFixture: [String: @Sendable (Data) throws -> Void] = [
    "info.json": model(Info.self),
    "meets.json": model(MeetsReply.self),
    "meet.json": model(MeetReply.self),
    "event.json": model(EventReply.self),
    "event-standings.json": model(EventReply.self),
    "entry.json": model(EntryReply.self),
    "entry-standings.json": model(EntryReply.self),
    "calendar.json": model(CalendarReply.self),
    "calendar-empty.json": model(CalendarReply.self),
    "athletes-search.json": model(AthleteSearchReply.self),
    "athletes-index.json": model(DiverIndex.self),
    "athletes-latest.json": model(LatestResultsReply.self),
    "athlete.json": model(AthleteReply.self),
    "athlete-bests.json": model(PersonalBestsReply.self),
    "athlete-place.json": model(PlaceReply.self),
    "compare.json": model(CompareReply.self),
    "clubs.json": model(ClubsReply.self),
    "club.json": model(ClubReply.self),
    "rankings.json": model(RankingsReply.self),
    "dive.json": model(DiveReply.self),
    "error.json": model(ErrorBody.self),
]

private let slugB = "b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2"

@Suite struct ContractTests {
    @Test func everyFixtureDecodes() throws {
        let names = try Fixture.names()
        #expect(names.count == 21)
        for name in names {
            guard let decode = modelByFixture[name] else {
                Issue.record("\(name) has no model in ContractTests: add one")
                continue
            }
            let data = try Fixture.data(name)
            #expect(throws: Never.self, "\(name)") { try decode(data) }
        }
    }

    @Test func everyModelHasItsFixture() throws {
        let names = try Fixture.names()
        for key in modelByFixture.keys {
            #expect(names.contains(key), "\(key) has no fixture file")
        }
    }

    @Test func infoFields() throws {
        let info = try Fixture.decode(Info.self, "info.json")
        #expect(info.apiVersion == 1)
        #expect(info.signedInAs == "parent@example.com")
    }

    @Test func meetsFields() throws {
        let reply = try Fixture.decode(MeetsReply.self, "meets.json")
        #expect(reply.meets.count == 3)
        #expect(reply.meets[0].city == "Sainte-Ondine")
        #expect(reply.meets[0].athleteCount == 4)
        #expect(reply.meets[2].startDate == nil)
        #expect(reply.meets.map(\.level) == [nil, nil, .regional])
    }

    @Test func meetFields() throws {
        let reply = try Fixture.decode(MeetReply.self, "meet.json")
        #expect(reply.events[1].sex == .mixed)
        #expect(reply.events[1].apparatus == "synchro_3m")
        #expect(reply.meet.sourceUrl.hasPrefix("https://"))
    }

    @Test func eventFields() throws {
        let reply = try Fixture.decode(EventReply.self, "event.json")
        #expect(reply.entries[1].status == .visitor)
        #expect(reply.entries[1].carriedTotal == 31.0)
        #expect(reply.entries[1].clubId == nil)
        #expect(reply.entries[2].rank == nil)
        #expect(reply.entries[2].status == .exhibition)
        #expect(reply.entries[0].divers[0].name == "COURVILLE, Alice")
        #expect(reply.entries.map(\.hasDives) == [true, false, false])
    }

    @Test func standingsEventFields() throws {
        let reply = try Fixture.decode(EventReply.self, "event-standings.json")
        #expect(reply.entries.map(\.ordinal) == [5, 6])
        #expect(reply.entries.map(\.total) == [200.5, 190.15])
        #expect(reply.entries.map(\.hasDives) == [false, false])
        #expect(reply.event.round == "prelim")
    }

    @Test func entryFields() throws {
        let reply = try Fixture.decode(EntryReply.self, "entry.json")
        #expect(reply.dives.count == 3)
        #expect(reply.dives[0].scores == [6.5, 7, 6.5, 7, 6.5])
        #expect(reply.dives[1].runningTotal == 78.2)
        #expect(reply.dives[2].performed == false)
        #expect(reply.entry.hasDives == true)
    }

    @Test func standingsEntryFields() throws {
        let reply = try Fixture.decode(EntryReply.self, "entry-standings.json")
        #expect(reply.dives.isEmpty)
        #expect(reply.entry.rank == 2)
        #expect(reply.entry.total == 200.5)
        #expect(reply.entry.hasDives == false)
    }

    @Test func calendarFields() throws {
        let reply = try Fixture.decode(CalendarReply.self, "calendar.json")
        #expect(reply.season?.season == "2026-2027")
        #expect(reply.entries[0].section == .provincial)
        #expect(reply.entries[0].links[0].label == "Invitation")
        #expect(reply.entries[1].startDate == nil)

        let empty = try Fixture.decode(CalendarReply.self, "calendar-empty.json")
        #expect(empty.season == nil)
        #expect(empty.entries.isEmpty)
    }

    @Test func latestResultsFields() throws {
        let reply = try Fixture.decode(LatestResultsReply.self, "athletes-latest.json")
        #expect(
            reply.merged["00000000-0000-4000-8000-000000000009"]
                == "00000000-0000-4000-8000-000000000001")
        #expect(reply.results[1].result.entry.club == nil)
        #expect(reply.results.map(\.result.entry.hasDives) == [true, true])
    }

    @Test func athleteFields() throws {
        let reply = try Fixture.decode(AthleteReply.self, "athlete.json")
        #expect(reply.results.count == 2)
        #expect(reply.results[1].event.round == "prelim")
        #expect(reply.results.map(\.entry.hasDives) == [true, false])
    }

    @Test func personalBestsFields() throws {
        let reply = try Fixture.decode(PersonalBestsReply.self, "athlete-bests.json")
        #expect(reply.periods.map(\.year) == [nil, 2026])
        #expect(reply.periods[0].boards == ["1m"])
        #expect(reply.periods[0].totals.map(\.dives) == [3])
        #expect(EventText.bestLabel(reply.periods[0].totals[0], lang: .fr) == "1\u{00A0}m · 13-14")
        #expect(reply.periods[0].dives.map(\.code) == ["103B", "5132D"])
        let entry = try Fixture.decode(EntryReply.self, "entry.json")
        #expect(entry.personalBests?.map(\.dives) == [3])
    }

    @Test func placeFields() throws {
        let reply = try Fixture.decode(PlaceReply.self, "athlete-place.json")
        #expect(reply.ageGroup == Place(place: 1, of: 1, tied: false))
        #expect(reply.club?.name == "CAVH")
        #expect(EventText.bestLabel(reply.total, lang: .fr) == "1\u{00A0}m · 13-14")
    }

    @Test func progressLinesDecode() throws {
        let json = #"""
            {"athlete":{"id":"i","name":"N"},"results":[],"progress":[{"board":"1m","mixed":false,"dives":3,"heights":[],"ageGroup":"13-14","results":[]}]}
            """#
        let reply = try DiveTenJSON.decoder.decode(AthleteReply.self, from: Data(json.utf8))
        #expect(reply.progress?.map(\.dives) == [3])
        let saved = Data(#"{"athlete":{"id":"i","name":"N"},"results":[]}"#.utf8)
        #expect(try DiveTenJSON.decoder.decode(AthleteReply.self, from: saved).progress == nil)
    }

    @Test func compareFields() throws {
        let reply = try Fixture.decode(CompareReply.self, "compare.json")
        #expect(reply.athletes.map(\.name) == ["COURVILLE, Alice", "VERVILLE, Chloé"])
        #expect(reply.personalBests.map { $0.totals.map { $0?.dives } } == [[3, nil]])
        #expect(reply.seasons.map(\.season) == ["2025-2026"])
        #expect(reply.medals.map(\.apparatus) == ["1m", "3m"])
        #expect(reply.medals.map { $0.counts.map(\.gold) } == [[1, 0], [0, 0]])
        #expect(reply.meets.count == 2)
    }

    @Test func missingHasDivesDecodesToNil() throws {
        let entry = Data(
            #"{"ordinal":1,"rank":1,"total":1.0,"carriedTotal":null,"status":"ranked","club":null,"clubId":null,"divers":[]}"#
                .utf8)
        let result = Data(
            #"{"ordinal":1,"rank":1,"total":1.0,"status":"ranked","club":null,"clubId":null}"#.utf8)
        #expect(try DiveTenJSON.decoder.decode(EntryItem.self, from: entry).hasDives == nil)
        #expect(try DiveTenJSON.decoder.decode(ResultEntry.self, from: result).hasDives == nil)
    }

    @Test func athleteSearchFields() throws {
        let reply = try Fixture.decode(AthleteSearchReply.self, "athletes-search.json")
        #expect(reply.athletes.map(\.name) == ["COURVILLE, Alice", "VERVILLE, Chloé"])
        #expect(reply.athletes.map(\.club) == ["CAVH", "PLPM"])
        #expect(reply.hasMore == false)
    }

    @Test func diverIndexFields() throws {
        let index = try Fixture.decode(DiverIndex.self, "athletes-index.json")
        #expect(index.generatedAt == "2026-11-15T12:00:00.000Z")
        #expect(index.divers.map(\.name) == ["BOISJOLI, Zoé", "COURVILLE, Alice", "LANCTÔT, Hugo", "VERVILLE, Chloé"])
        #expect(index.divers[1].id == "00000000-0000-4000-8000-000000000001")
        #expect(index.divers.map(\.club) == ["CAVH", "CAVH", "CPSO", "PLPM"])
        #expect(index.divers[3].aliases == ["VERVILLE, CHLOE"])
        let noClub = try DiveTenJSON.decoder.decode(DiverIndexItem.self, from: Data(#"["x","X, Y",null,["X, Y"]]"#.utf8))
        #expect(noClub.club == nil)
        #expect(noClub.aliases == ["X, Y"])
    }

    @Test func missingLevelAndClubDecodeToNil() throws {
        let meet = Data(
            #"{"slug":"s","name":"N","venue":null,"city":null,"startDate":null,"endDate":null,"eventCount":0,"athleteCount":0}"#
                .utf8)
        let athlete = Data(#"{"id":"i","name":"N"}"#.utf8)
        #expect(try DiveTenJSON.decoder.decode(MeetListItem.self, from: meet).level == nil)
        #expect(try DiveTenJSON.decoder.decode(AthleteSearchItem.self, from: athlete).club == nil)
    }

    @Test func clubFields() throws {
        let reply = try Fixture.decode(ClubReply.self, "club.json")
        #expect(reply.athletes[2].latestMeet.slug == slugB)
        #expect(reply.meets[1].venue == "Piscine régionale de Val-des-Hérons")
    }

    @Test func errorFields() throws {
        #expect(try Fixture.decode(ErrorBody.self, "error.json").error == "not_found")
    }

    @Test func unknownValuesFallBack() throws {
        let json = #"{"ordinal":3,"title":"X","sex":"Z","ageGroup":"Open","apparatus":null,"round":null,"entryCount":0}"#
        let item = try DiveTenJSON.decoder.decode(EventItem.self, from: Data(json.utf8))
        #expect(item.sex == .unknown)
        #expect(item.apparatus == nil)
    }

    @Test func unknownMeetLevelFallsBack() throws {
        let base =
            #"{"slug":"s","name":"N","venue":null,"city":null,"startDate":null,"endDate":null,"eventCount":0,"athleteCount":0"#
        let unknown = Data((base + #","level":"olympic"}"#).utf8)
        let none = Data((base + #","level":null}"#).utf8)
        #expect(try DiveTenJSON.decoder.decode(MeetListItem.self, from: unknown).level == .unknown)
        #expect(try DiveTenJSON.decoder.decode(MeetListItem.self, from: none).level == nil)
    }

    @Test func teamDiveDecodes() throws {
        let json = """
            {"round":1,"code":"5231D","height":"3m","diverPositions":[1,3],"dd":2.0,"scores":[6,6,6],
             "penalty":null,"points":36,"runningTotal":36,"rankAfter":null,"performed":true}
            """
        let dive = try DiveTenJSON.decoder.decode(Dive.self, from: Data(json.utf8))
        #expect(dive.diverPositions == [1, 3])
        #expect(dive.height == "3m")
    }

    @Test func clubAggregates() throws {
        let reply = try Fixture.decode(ClubReply.self, "club.json")
        #expect(reply.medals == reply.seasons?.first?.medals)
        #expect(reply.meets.map(\.city) == ["Sainte-Ondine", "Val-des-Hérons"])
        #expect(reply.ageGroups?.map(\.athleteCount) == [3])
        #expect(reply.bestByApparatus?.map(\.apparatus) == ["1m", "3m"])
        #expect(reply.bestByApparatus?.last?.athletes.map(\.medals.silver) == [1, 0])
    }

    /// A club reply saved before the aggregates existed still decodes.
    @Test func clubReplyWithoutAggregates() throws {
        let old = Data(
            #"{"club":{"id":"c","code":"C","name":"C","athleteCount":0,"meetCount":0},"athletes":[],"meets":[{"slug":"s","name":"M","venue":null,"startDate":null,"endDate":null}]}"#
                .utf8)
        let reply = try DiveTenJSON.decoder.decode(ClubReply.self, from: old)
        #expect(reply.medals == nil)
        #expect(reply.meets[0].city == nil)
    }

    @Test func datesAreNilOrIso() throws {
        let iso = /\d{4}-\d{2}-\d{2}/
        var dates: [String?] = []
        for meet in try Fixture.decode(MeetsReply.self, "meets.json").meets {
            dates += [meet.startDate, meet.endDate]
        }
        let meet = try Fixture.decode(MeetReply.self, "meet.json").meet
        dates += [meet.startDate, meet.endDate]
        for result in try Fixture.decode(AthleteReply.self, "athlete.json").results {
            dates += [result.meet.startDate, result.meet.endDate]
        }
        let club = try Fixture.decode(ClubReply.self, "club.json")
        for athlete in club.athletes { dates += [athlete.latestMeet.startDate, athlete.latestMeet.endDate] }
        for meet in club.meets { dates += [meet.startDate, meet.endDate] }
        for entry in try Fixture.decode(CalendarReply.self, "calendar.json").entries {
            dates += [entry.startDate, entry.endDate]
        }
        for date in dates {
            guard let date else { continue }
            #expect(date.wholeMatch(of: iso) != nil, "\(date)")
        }
    }
}
