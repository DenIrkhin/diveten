import Foundation
import Testing

@testable import DiveTenKit

private func meetItem(
    _ name: String, slug: String, events: Int = 1, athletes: Int = 1, start: String? = nil,
    level: MeetLevel? = nil
) -> MeetListItem {
    MeetListItem(
        slug: slug, name: name, venue: nil, city: nil, startDate: start, endDate: nil, eventCount: events,
        athleteCount: athletes, level: level)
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
        #expect(MeetList.filter(meets, query: "centre aquatique", level: nil).map(\.slug) == [s1])
        #expect(MeetList.filter(meets, query: "regionale", level: nil).map(\.slug) == [s2])
        #expect(MeetList.filter(meets, query: "  ", level: nil).count == 3)
    }

    @Test func meetFilterByLevel() throws {
        let meets = try fixtureMeets()
        #expect(MeetList.filter(meets, query: "", level: .regional).map(\.slug) == [s3])
        #expect(MeetList.filter(meets, query: "", level: .provincial).isEmpty)
        #expect(MeetList.filter(meets, query: "", level: nil).count == 3)
        #expect(MeetList.filter(meets, query: "hiver", level: .regional).map(\.slug) == [s3])
        #expect(MeetList.filter(meets, query: "ondine", level: .regional).isEmpty)
        let made = [
            meetItem("A", slug: "a", level: .unknown), meetItem("B", slug: "b"),
            meetItem("C", slug: "c", level: .national),
        ]
        #expect(MeetList.filter(made, query: "", level: nil).map(\.slug) == ["a", "b", "c"])
        #expect(MeetList.filter(made, query: "", level: .national).map(\.slug) == ["c"])
        #expect(MeetList.filter(made, query: "", level: .regional).isEmpty)
        #expect(MeetList.filter(made, query: "", level: .provincial).isEmpty)
        #expect(MeetList.filter(made, query: "", level: .international).isEmpty)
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

    @Test func calendarFilter() throws {
        let entries = try Fixture.decode(CalendarReply.self, "calendar.json").entries
        #expect(CalendarOrder.filter(entries, query: "ondine").map(\.position) == [1])
        #expect(CalendarOrder.filter(entries, query: "noel").map(\.position) == [1])
        #expect(CalendarOrder.filter(entries, query: "HÉRONS").map(\.position) == [3])
        #expect(CalendarOrder.filter(entries, query: "régionale").map(\.position) == [2])
        #expect(CalendarOrder.filter(entries, query: "  ").count == 3)
        #expect(CalendarOrder.filter(entries, query: "zzz").isEmpty)
        let fields = [calendarEntry(1, "Coupe", place: "Lévis"), calendarEntry(2, "Omnium", code: "AB12")]
        #expect(CalendarOrder.filter(fields, query: "levis").map(\.position) == [1])
        #expect(CalendarOrder.filter(fields, query: "ab12").map(\.position) == [2])
    }

    @Test func calendarSortByDates() throws {
        let entries = try Fixture.decode(CalendarReply.self, "calendar.json").entries
        let split = CalendarOrder.split(entries, today: "2026-11-15")
        #expect(CalendarOrder.sort(split.upcoming, by: .dates, direction: .asc, lang: .fr) == split.upcoming)
        #expect(CalendarOrder.sort(split.past, by: .dates, direction: .asc, lang: .fr) == split.past)
        let mixed = [
            calendarEntry(4, "D", start: "2026-12-01"), calendarEntry(2, "B"),
            calendarEntry(1, "A", start: "2026-12-01"), calendarEntry(3, "C", start: "2026-10-01"),
            calendarEntry(5, "E"),
        ]
        let positions = { (list: [CalendarEntry]) in list.map(\.position) }
        #expect(positions(CalendarOrder.sort(mixed, by: .dates, direction: .asc, lang: .fr)) == [3, 1, 4, 2, 5])
        #expect(positions(CalendarOrder.sort(mixed, by: .dates, direction: .desc, lang: .fr)) == [4, 1, 3, 2, 5])
    }

    @Test func calendarSortByNameAndLevel() {
        let entries = [
            calendarEntry(1, "Omnium", section: .regional, start: "2026-12-05"),
            calendarEntry(2, "coupe d'été", section: .provincial, start: "2027-01-10"),
            calendarEntry(3, "Coupe 10", section: .other),
            calendarEntry(4, "Coupe 9", section: .provincial, start: "2026-11-20"),
            calendarEntry(5, "Défi", section: .unknown, start: "2026-10-01"),
            calendarEntry(6, "Régionale", section: .regional),
        ]
        let titles = { (list: [CalendarEntry]) in list.map(\.title) }
        let positions = { (list: [CalendarEntry]) in list.map(\.position) }
        let byName = ["Coupe 9", "Coupe 10", "coupe d'été", "Défi", "Omnium", "Régionale"]
        #expect(titles(CalendarOrder.sort(entries, by: .name, direction: .asc, lang: .fr)) == byName)
        #expect(titles(CalendarOrder.sort(entries, by: .name, direction: .desc, lang: .fr)) == byName.reversed())
        #expect(positions(CalendarOrder.sort(entries, by: .level, direction: .asc, lang: .fr)) == [4, 2, 1, 6, 5, 3])
        #expect(positions(CalendarOrder.sort(entries, by: .level, direction: .desc, lang: .fr)) == [5, 3, 1, 6, 4, 2])
        let tie = [calendarEntry(1, "Omnium", start: "2026-12-05"), calendarEntry(2, "omnium", start: "2026-09-01")]
        #expect(positions(CalendarOrder.sort(tie, by: .name, direction: .desc, lang: .fr)) == [2, 1])
        #expect(CalendarSort.allCases.allSatisfy { $0.defaultDirection == .asc })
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

    @Test func meetMonthsFollowTheWeb() throws {
        let meets = [
            meetItem("X", slug: "x", start: "2026-02-12"),
            meetItem("Y", slug: "y", start: "2026-02-01"),
            meetItem("Z", slug: "z", start: "2025-11-21"),
            meetItem("U", slug: "u"),
        ]
        let desc = MeetList.sort(meets, by: .dates, direction: .desc, lang: .fr)
        let months = MeetList.months(desc, lang: .fr)
        #expect(months.map(\.label) == ["Février 2026", "Novembre 2025", nil])
        #expect(slugs(months[0].meets) == ["x", "y"])
        let asc = MeetList.sort(meets, by: .dates, direction: .asc, lang: .fr)
        #expect(MeetList.months(asc, lang: .fr).map(\.label) == ["Novembre 2025", "Février 2026", nil])
        #expect(MeetList.months(desc, lang: .en).map(\.label) == ["February 2026", "November 2025", nil])
        let sample = MeetList.sort(try fixtureMeets(), by: .dates, direction: .desc, lang: .fr)
        let sampleMonths = MeetList.months(sample, lang: .fr)
        #expect(sampleMonths.map(\.label) == ["Février 2026", "Novembre 2025", nil])
        #expect(sampleMonths.map(\.meets.count) == [1, 1, 1])
    }
}
