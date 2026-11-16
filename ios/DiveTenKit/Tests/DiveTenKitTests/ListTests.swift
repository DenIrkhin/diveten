import Foundation
import Testing

@testable import DiveTenKit

private func meetItem(
    _ name: String, slug: String, events: Int = 1, athletes: Int = 1, start: String? = nil
) -> MeetListItem {
    MeetListItem(
        slug: slug, name: name, venue: nil, city: nil, startDate: start, endDate: nil, eventCount: events,
        athleteCount: athletes)
}

private func club(_ code: String, id: String, athletes: Int) -> ClubItem {
    ClubItem(id: id, code: code, name: code, athleteCount: athletes, meetCount: 1)
}

private func slugs(_ meets: [MeetListItem]) -> [String] { meets.map(\.slug) }

private let s1 = "5ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad15ad1"
private let s2 = "b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2b0a2"
private let s3 = "c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4c3d4"

private func fixtureMeets() throws -> [MeetListItem] {
    try Fixture.decode(MeetsReply.self, "meets.json").meets
}

@Suite struct ListTests {
    @Test func normalizeNames() {
        #expect(normalizeName("  Élodie   d'Été ") == "ELODIE D'ETE")
        #expect(normalizeName("Straße") == "STRASSE")
    }

    @Test func meetFilter() throws {
        let meets = try fixtureMeets()
        #expect(MeetList.filter(meets, query: "centre aquatique").map(\.slug) == [s1])
        #expect(MeetList.filter(meets, query: "regionale").map(\.slug) == [s2])
        #expect(MeetList.filter(meets, query: "  ").count == 3)
    }

    @Test func meetSortByDates() throws {
        let meets = try fixtureMeets()
        #expect(slugs(MeetList.sort(meets, by: .dates, direction: .desc, lang: .fr)) == [s1, s2, s3])
        #expect(slugs(MeetList.sort(meets, by: .dates, direction: .asc, lang: .fr)) == [s2, s1, s3])
    }

    @Test func meetSortByNameAndCounts() throws {
        let meets = try fixtureMeets()
        let names = { (list: [MeetListItem]) in list.map(\.name) }
        let asc = ["Championnat régional d'hiver", "Invitation d'automne de Val-des-Hérons 2025", "Omnium de Sainte-Ondine 2026"]
        #expect(names(MeetList.sort(meets, by: .name, direction: .asc, lang: .fr)) == asc)
        #expect(names(MeetList.sort(meets, by: .name, direction: .desc, lang: .fr)) == asc.reversed())
        let byEvents = MeetList.sort(meets, by: .events, direction: .desc, lang: .fr)
        #expect(byEvents.first?.slug == s1)
        #expect(byEvents.dropFirst().map(\.name) == ["Championnat régional d'hiver", "Invitation d'automne de Val-des-Hérons 2025"])
        #expect(MeetList.sort(meets, by: .athletes, direction: .asc, lang: .fr).first?.slug == s3)
    }

    @Test func meetNamesSortNumericallyAndByCollatorThenSlug() {
        let numeric = [meetItem("Coupe 10", slug: "a"), meetItem("Coupe 9", slug: "b")]
        #expect(MeetList.sort(numeric, by: .name, direction: .asc, lang: .fr).map(\.name) == ["Coupe 9", "Coupe 10"])

        let tie = [meetItem("Coupe Été", slug: "b1"), meetItem("coupe ete", slug: "a1")]
        #expect(slugs(MeetList.sort(tie, by: .name, direction: .asc, lang: .fr)) == ["a1", "b1"])
    }

    @Test func meetDefaultDirections() {
        #expect(MeetSort.dates.defaultDirection == .desc)
        #expect(MeetSort.name.defaultDirection == .asc)
        #expect(MeetSort.events.defaultDirection == .asc)
        #expect(MeetSort.athletes.defaultDirection == .asc)
    }

    @Test func eventFilter() throws {
        var events = try Fixture.decode(MeetReply.self, "meet.json").events
        events.append(EventItem(ordinal: 3, title: "Sans sexe", sex: nil, ageGroup: "Open", apparatus: nil, round: nil, entryCount: 0))
        #expect(EventFilter.events(events, sex: .female).map(\.ordinal) == [1])
        #expect(EventFilter.events(events, sex: .mixed).map(\.ordinal) == [2])
        #expect(EventFilter.events(events, sex: nil).count == 3)
    }

    @Test func clubFilterAndSort() throws {
        let clubs = try Fixture.decode(ClubsReply.self, "clubs.json").clubs
        #expect(ClubList.filter(clubs, query: "ondine").map(\.code) == ["CPSO"])
        #expect(ClubList.filter(clubs, query: "cavh").map(\.code) == ["CAVH"])
        #expect(ClubList.sort(clubs, by: .code, direction: .asc, lang: .fr).map(\.code) == ["CAVH", "CPSO"])
        #expect(ClubList.sort(clubs, by: .athletes, direction: .desc, lang: .fr).first?.code == "CAVH")
        #expect(ClubSort.meets.defaultDirection == .asc)
    }

    @Test func clubTiesFallToCodeThenId() {
        let tied = [
            club("B", id: "2", athletes: 5), club("A", id: "9", athletes: 5), club("A", id: "1", athletes: 5),
        ]
        let sorted = ClubList.sort(tied, by: .athletes, direction: .desc, lang: .fr)
        #expect(sorted.map(\.id) == ["1", "9", "2"])
    }

    @Test func calendarSplit() throws {
        let entries = try Fixture.decode(CalendarReply.self, "calendar.json").entries
        let now = CalendarOrder.split(entries, today: "2026-11-14")
        #expect(now.upcoming.map(\.position) == [1, 2])
        #expect(now.past.map(\.position) == [3])

        let lastDay = CalendarOrder.split(entries, today: "2026-12-06")
        #expect(lastDay.upcoming.map(\.position) == [1, 2])

        let after = CalendarOrder.split(entries, today: "2026-12-07")
        #expect(after.upcoming.map(\.position) == [2])
        #expect(after.past.map(\.position) == [3, 1])
    }

    @Test func torontoToday() {
        let late = ISO8601DateFormatter().date(from: "2026-11-15T03:30:00Z")!
        let early = ISO8601DateFormatter().date(from: "2026-11-15T05:30:00Z")!
        #expect(CalendarOrder.torontoToday(late) == "2026-11-14")
        #expect(CalendarOrder.torontoToday(early) == "2026-11-15")
    }

    @Test func athleteSearchNeedsTwoLetters() {
        #expect(!AthleteSearch.canSearch("é"))
        #expect(!AthleteSearch.canSearch(" a "))
        #expect(AthleteSearch.canSearch("Al"))
        #expect(AthleteSearch.canSearch("ÉÉ"))
    }
}
