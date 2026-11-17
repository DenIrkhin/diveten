import Foundation
import Testing

@testable import DiveTenKit

/// A made-up calendar entry: no date text, no links.
func calendarEntry(
    _ position: Int, _ title: String, section: CalendarSection = .other, start: String? = nil,
    end: String? = nil, place: String? = nil, code: String? = nil
) -> CalendarEntry {
    CalendarEntry(
        position: position, section: section, title: title, dateText: nil, startDate: start, endDate: end,
        place: place, sportityCode: code, links: [])
}

private func month(_ year: Int, _ month: Int) -> YearMonth {
    YearMonth(year: year, month: month)
}

@Suite struct CalendarMonthTests {
    @Test func weeksStartOnSunday() {
        // 1 February 2026 is a Sunday (28 days), 1 December 2026 a Tuesday, 1 August 2026 a Saturday.
        let february = CalendarMonth.weeks(month(2026, 2), entries: [])
        #expect(february.count == 4)
        #expect(february[0][0]?.date == "2026-02-01")
        #expect(february.joined().allSatisfy { $0 != nil })

        let december = CalendarMonth.weeks(month(2026, 12), entries: [])
        #expect(december.count == 5)
        #expect(december.allSatisfy { $0.count == 7 })
        #expect(december[0].map { $0?.day } == [nil, nil, 1, 2, 3, 4, 5])
        #expect(december[4].map { $0?.day } == [27, 28, 29, 30, 31, nil, nil])

        #expect(CalendarMonth.weeks(month(2026, 8), entries: []).count == 6)
    }

    @Test func multiDayCrossMonthAndUndatedEntries() {
        let entries = [
            calendarEntry(1, "Invitation", start: "2026-12-04", end: "2026-12-06"),
            calendarEntry(2, "Omnium", start: "2026-11-29", end: "2026-12-02"),
            calendarEntry(3, "Défi", start: "2026-12-05"),
            calendarEntry(4, "Coupe", start: "2026-12-20", end: "2026-12-18"),
            calendarEntry(5, "Régionale"),
            calendarEntry(6, "Date fautive", start: "2026-02-30"),
        ]
        let on = { (yearMonth: YearMonth, date: String) -> [Int] in
            CalendarMonth.weeks(yearMonth, entries: entries).joined().compactMap { $0 }
                .first { $0.date == date }?.entries.map(\.position) ?? []
        }
        #expect(on(month(2026, 11), "2026-11-28") == [])
        #expect(on(month(2026, 11), "2026-11-29") == [2])
        #expect(on(month(2026, 11), "2026-11-30") == [2])
        #expect(on(month(2026, 12), "2026-12-01") == [2])
        #expect(on(month(2026, 12), "2026-12-02") == [2])
        #expect(on(month(2026, 12), "2026-12-03") == [])
        #expect(on(month(2026, 12), "2026-12-04") == [1])
        #expect(on(month(2026, 12), "2026-12-05") == [1, 3])
        #expect(on(month(2026, 12), "2026-12-06") == [1])
        #expect(on(month(2026, 12), "2026-12-07") == [])
        // An end before the start (the ingest drops these) marks the start day only.
        #expect(on(month(2026, 12), "2026-12-18") == [])
        #expect(on(month(2026, 12), "2026-12-20") == [4])
        #expect(CalendarMonth.undated(entries).map(\.position) == [5, 6])
    }

    @Test func rangeRunsFromTheFirstToTheLastMonth() {
        let season = [
            calendarEntry(1, "Coupe", start: "2026-10-18", end: "2026-10-18"),
            calendarEntry(2, "Invitation", start: "2026-12-04", end: "2026-12-06"),
            calendarEntry(3, "Régionale"),
            calendarEntry(4, "Omnium", start: "2027-01-30", end: "2027-02-01"),
        ]
        #expect(CalendarMonth.range(season, today: "2026-11-15") == month(2026, 10)...month(2027, 2))
        #expect(CalendarMonth.range(season, today: "2026-08-20") == month(2026, 8)...month(2027, 2))
        #expect(CalendarMonth.range(season, today: "2027-04-02") == month(2026, 10)...month(2027, 4))
        #expect(CalendarMonth.range([season[2]], today: "2026-11-15") == month(2026, 11)...month(2026, 11))

        #expect(CalendarMonth.opening(season, today: "2026-11-15") == month(2026, 12))
        #expect(CalendarMonth.opening(season, today: "2026-12-20") == month(2026, 12))
        #expect(CalendarMonth.opening(season, today: "2026-10-01") == month(2026, 10))
        #expect(CalendarMonth.opening(season, today: "2027-02-15") == month(2027, 2))
        #expect(CalendarMonth.opening(season, today: "2027-03-10") == month(2027, 3))
        #expect(CalendarMonth.opening([season[2]], today: "2026-11-15") == month(2026, 11))
    }

    @Test func defaultDayIsTheNextDayWithAMeet() {
        let entries = [
            calendarEntry(1, "Invitation", start: "2026-12-04", end: "2026-12-06"),
            calendarEntry(2, "Coupe", start: "2026-12-20", end: "2026-12-20"),
        ]
        let december = CalendarMonth.weeks(month(2026, 12), entries: entries)
        #expect(CalendarMonth.defaultDay(december, today: "2026-11-15") == "2026-12-04")
        #expect(CalendarMonth.defaultDay(december, today: "2026-12-05") == "2026-12-05")
        #expect(CalendarMonth.defaultDay(december, today: "2026-12-10") == "2026-12-20")
        #expect(CalendarMonth.defaultDay(december, today: "2027-01-10") == "2026-12-04")
        let november = CalendarMonth.weeks(month(2026, 11), entries: entries)
        #expect(CalendarMonth.defaultDay(november, today: "2026-11-15") == nil)
    }

    @Test func titlesWeekdaysAndMonths() {
        #expect(CalendarMonth.title(month(2026, 12), lang: .fr) == "décembre 2026")
        #expect(CalendarMonth.title(month(2026, 12), lang: .en) == "December 2026")
        #expect(CalendarMonth.weekdayInitials(lang: .fr) == ["D", "L", "M", "M", "J", "V", "S"])
        #expect(CalendarMonth.weekdayInitials(lang: .en) == ["S", "M", "T", "W", "T", "F", "S"])
        #expect(month(2026, 12).next == month(2027, 1))
        #expect(month(2027, 1).previous == month(2026, 12))
        #expect(month(2026, 12) < month(2027, 1))
        #expect(YearMonth(day: "2026-02-30") == nil)
        #expect(YearMonth(day: nil) == nil)
        #expect(YearMonth(today: "2026-11-15") == month(2026, 11))
    }
}
