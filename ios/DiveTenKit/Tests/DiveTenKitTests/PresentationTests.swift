import Foundation
import Testing

@testable import DiveTenKit

@Suite struct MeetDaysTests {
    @Test func daysAreTheBookletDays() throws {
        let days = try #require(MeetDays(start: "2026-11-30", end: "2026-12-02"))
        #expect([days.first.year, days.first.month, days.first.day] == [2026, 11, 30])
        #expect([days.last.year, days.last.month, days.last.day] == [2026, 12, 2])
    }

    @Test func oneDateIsOneDay() throws {
        let days = try #require(MeetDays(start: nil, end: "2026-12-02"))
        #expect(days.first == days.last)
    }

    @Test func noUsableDateIsNil() {
        #expect(MeetDays(start: nil, end: nil) == nil)
        #expect(MeetDays(start: "2026-02-30", end: nil) == nil)
        #expect(MeetDays(start: "2026-12-02", end: "bientôt") == nil)
        #expect(MeetDays(start: "2026-12-02", end: "2026-12-01") == nil)
    }
}

@Suite struct PresentationTests {
    @Test func droppedScoresFollowThePanelRule() throws {
        let entry = try Fixture.decode(EntryReply.self, "entry.json")
        #expect(Scores.dropped(entry.dives[0].scores, apparatus: "1m") == [0, 3])
        #expect(Scores.dropped(entry.dives[1].scores, apparatus: "1m") == [2, 4])
        #expect(Scores.dropped([6, 7, 8], apparatus: "3m") == [])
        #expect(Scores.dropped([5, 6, 7, 8, 9, 6, 7], apparatus: "platform") == [0, 1, 3, 4])
        #expect(Scores.dropped([6, 7, 8, 9], apparatus: "3m") == [])
    }

    @Test func synchroAndRipPanels() {
        #expect(Scores.dropped([6, 7, 8, 9, 5, 6, 7, 8, 9], apparatus: "synchro_3m") == [0, 3, 4, 8])
        #expect(Scores.dropped([6, 7, 5, 6, 7, 8, 9], apparatus: "synchro_10m") == [2, 6])
        #expect(Scores.dropped([5, 6, 7, 8, 9, 6], apparatus: "synchro_3m") == [])
        #expect(Scores.dropped([5, 6, 7, 8, 9], apparatus: "rip") == [])
    }

    @Test func eventLabelsMatchTheWeb() throws {
        let events = try Fixture.decode(MeetReply.self, "meet.json").events
        #expect(EventText.label(events[0], lang: .fr) == "Filles 13-14 1\u{00A0}m Finale")
        #expect(EventText.label(events[0], lang: .en) == "Girls 13-14 1\u{00A0}m Final")
        #expect(EventText.label(events[1], lang: .fr) == "Mixte Open Synchro 3\u{00A0}m Finale")
        #expect(EventText.label(events[1], lang: .en) == "Mixed Open Synchro 3\u{00A0}m Final")
    }

    @Test func eventLabelEdgeCases() {
        // No board: the booklet's title.
        #expect(
            EventText.label(
                title: "Épreuve libre", sex: .female, ageGroup: "Open", apparatus: nil, round: "final",
                lang: .fr) == "Épreuve libre")
        // No round and no sex word: the booklet's title.
        #expect(
            EventText.label(title: "Open 1m", sex: nil, ageGroup: "Open", apparatus: "1m", round: nil, lang: .en)
                == "Open 1m")
        // A team prints no round; French puts the sex after the board.
        #expect(
            EventText.label(
                title: "Mixed Team", sex: .mixed, ageGroup: "Open", apparatus: "team", round: nil, lang: .fr)
                == "Équipe mixte Open")
        #expect(
            EventText.label(
                title: "Mixed Team", sex: .mixed, ageGroup: "Open", apparatus: "team", round: nil, lang: .en)
                == "Mixed Open Team")
        // The age group loses "- Groupe" and says Other in the page's language.
        #expect(
            EventText.label(
                title: "Garçons 3m", sex: .male, ageGroup: "12-13 - Groupe A", apparatus: "3m",
                round: "prelim", lang: .fr) == "Garçons 12-13 A 3\u{00A0}m Préliminaires")
        #expect(
            EventText.label(
                title: "Boys Other 3m", sex: .male, ageGroup: "Other", apparatus: "3m", round: "semi",
                lang: .fr) == "Garçons Autre 3\u{00A0}m Demi-finale")
        // The sex field when the title starts with no sex word.
        #expect(
            EventText.label(
                title: "13-14 1m", sex: .female, ageGroup: "13-14", apparatus: "1m", round: nil, lang: .en)
                == "Women 13-14 1\u{00A0}m")
    }

    @Test func boardsKeepTheMeetPagesOrder() throws {
        let events = try Fixture.decode(MeetReply.self, "meet.json").events
        let unknown = EventItem(
            ordinal: 9, title: "Exemple", sex: nil, ageGroup: "Open", apparatus: "new_board", round: nil,
            entryCount: 1)
        let groups = EventText.groups([unknown] + events.reversed())
        #expect(groups.map(\.apparatus) == ["1m", "synchro_3m", nil])
        #expect(groups.last?.events == [unknown])
        #expect(EventText.label(unknown, lang: .fr) == "Exemple")
        #expect(EventText.board("platform", lang: .fr) == "Plate-forme")
        #expect(EventText.board("new_board", lang: .en) == "Other")
        #expect(EventText.board(nil, lang: .fr) == "Autres")
        #expect(EventText.board("3m", lang: .en) == "3\u{00A0}m")
        #expect(EventText.board("synchro_10m", lang: .fr) == "Synchro 10\u{00A0}m")
        #expect(EventText.round("repechage", lang: .fr) == "Repêchage")
        #expect(EventText.round(nil, lang: .en) == nil)
    }

    @Test func datesFollowTheWebsRules() {
        #expect(DateText.range(nil, nil, lang: .fr) == nil)
        #expect(DateText.range("2026-02-30", nil, lang: .fr) == nil)
        #expect(DateText.range("2026-02-15", "2026-02-12", lang: .en) == nil)
        #expect(DateText.range("2026-02-12", "garbage", lang: .en) == nil)
        let single = DateText.range("2026-02-12", "2026-02-12", lang: .fr)
        #expect(single == DateText.range("2026-02-12", nil, lang: .fr))
        #expect(single?.contains("février") == true && single?.contains("2026") == true)
        let span = DateText.range("2026-02-12", "2026-02-15", lang: .en)
        #expect(span?.contains("February") == true && span?.contains("15") == true)
        #expect(DateText.range(nil, "2025-11-23", lang: .en)?.contains("November") == true)
    }

    @Test func calendarLinksFollowTheWeb() {
        for lang in Lang.allCases {
            #expect(CalendarLinks.kind(" Invitation ", lang: lang) == .invitation)
            #expect(CalendarLinks.kind("Formulaire d’inscription", lang: lang) == .registration)
            #expect(CalendarLinks.kind("Résultats", lang: lang) == .results)
            #expect(CalendarLinks.kind(" RESULTATS ", lang: lang) == .results)
            #expect(CalendarLinks.kind("Résultats finaux", lang: lang) == .other)
            #expect(CalendarLinks.kind("HORAIRE", lang: lang) == .schedule)
            #expect(CalendarLinks.kind("Programme  officiel", lang: lang) == .program)
            #expect(CalendarLinks.kind("Liste d’éligibilité", lang: lang) == .eligibility)
            #expect(CalendarLinks.kind("Devis technique", lang: lang) == .technical)
            #expect(CalendarLinks.kind("Détails", lang: lang) == .details)
            #expect(CalendarLinks.kind("Horairement", lang: lang) == .other)
            #expect(CalendarLinks.kind("Guide des bénévoles", lang: lang) == .other)
        }
        #expect(CalendarLinks.kind("Horaire préliminaire des épreuves", lang: .en) == .schedule)
        #expect(CalendarLinks.kind("Horaire préliminaire des épreuves", lang: .fr) == .other)
        #expect(CalendarLinks.kind("Devis technique Val-des-Hérons 2026", lang: .en) == .technical)
        #expect(CalendarLinks.kind("Devis technique Val-des-Hérons 2026", lang: .fr) == .other)
        #expect(CalendarLinks.isSafe("https://example.org/a.pdf"))
        #expect(CalendarLinks.isSafe("http://localhost:8788/a.pdf"))
        #expect(!CalendarLinks.isSafe("http://example.org/a.pdf"))
        #expect(!CalendarLinks.isSafe("javascript:alert(1)"))
    }

    private func result(
        _ slug: Character, apparatus: String?, ageGroup: String, total: Double,
        status: EntryStatus = .ranked, rank: Int? = 1, start: String = "2026-02-14"
    ) -> AthleteResult {
        AthleteResult(
            meet: MeetRef(slug: String(repeating: slug, count: 64), name: "Meet \(slug)", startDate: start, endDate: nil),
            event: EventDetail(
                ordinal: 1, title: "Épreuve", sex: .female, ageGroup: ageGroup, apparatus: apparatus, round: "prelim"),
            entry: ResultEntry(
                ordinal: 1, rank: rank, total: total, status: status, club: nil, clubId: nil, hasDives: true))
    }

    @Test func bestTotalsKeepEachBoardAndAgeGroupsBest() {
        let rows = [
            result("a", apparatus: "3m", ageGroup: "Junior", total: 82.2),
            result("b", apparatus: "3m", ageGroup: "Junior - Groupe", total: 162.9),
            result("c", apparatus: "3m", ageGroup: "A", total: 50, status: .visitor, rank: 2),
            result("d", apparatus: "1m", ageGroup: "A", total: 999, status: .exhibition, rank: nil),
            result("e", apparatus: "team", ageGroup: "", total: 999),
            result("f", apparatus: nil, ageGroup: "", total: 999),
            result("1", apparatus: "1m", ageGroup: "A", total: 60),
            result("2", apparatus: "1m", ageGroup: "A", total: 60, start: "2026-05-09"),
        ]
        func summary(_ list: [AthleteResult]) -> [String] {
            EventText.bestTotals(list, lang: .fr).map { "\($0.label)|\($0.result.entry.total)|\($0.result.meet.slug.first!)" }
        }
        #expect(
            summary(rows) == ["1\u{00A0}m · A|60.0|2", "3\u{00A0}m · A|50.0|c", "3\u{00A0}m · Junior|162.9|b"])
        var reversed = rows
        reversed.swapAt(6, 7)
        #expect(summary(reversed) == summary(rows))
        let withTower = rows + [result("t", apparatus: "tower", ageGroup: "A", total: 10)]
        let last = EventText.bestTotals(withTower, lang: .fr).last
        #expect(last?.label == "Autres · A")
    }

    @Test func bestTotalsOfTheSampleDiver() throws {
        let reply = try Fixture.decode(AthleteReply.self, "athlete.json")
        let best = EventText.bestTotals(reply.results, lang: .fr)
        #expect(best.map(\.label) == ["1\u{00A0}m · 13-14", "3\u{00A0}m · 13-14"])
        #expect(best.map(\.result.entry.total) == [78.2, 190.15])
    }

    @Test func boardsKeepResultsByBoard() {
        let rows = [
            result("a", apparatus: "3m", ageGroup: "A", total: 1),
            result("b", apparatus: "1m", ageGroup: "A", total: 2),
            result("c", apparatus: nil, ageGroup: "A", total: 3),
            result("d", apparatus: "tower", ageGroup: "A", total: 4),
            result("e", apparatus: "3m", ageGroup: "A", total: 5),
        ]
        let boards = EventText.boards(rows)
        #expect(boards.map(\.apparatus) == ["1m", "3m", nil])
        func slugs(_ board: BoardResults) -> [Character] { board.results.map { $0.meet.slug.first! } }
        #expect(slugs(boards[1]) == ["a", "e"])
        #expect(slugs(boards[2]) == ["c", "d"])
    }
}
