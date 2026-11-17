import Foundation

/// A month of the Gregorian calendar, for the calendar's month view.
public struct YearMonth: Hashable, Comparable, Sendable {
    public let year: Int
    /// 1 to 12.
    public let month: Int

    public init(year: Int, month: Int) {
        self.year = year
        self.month = month
    }

    /// The month of a real `YYYY-MM-DD` day (`DateText.day`); `nil` otherwise.
    public init?(day: String?) {
        guard let day, DateText.day(day) != nil, let year = Int(day.prefix(4)),
            let month = Int(day.dropFirst(5).prefix(2))
        else { return nil }
        self.init(year: year, month: month)
    }

    /// The month of today's `YYYY-MM-DD` (`AppModel.today`); a malformed value gives this month in
    /// Toronto, as `CalendarOrder.torontoToday`.
    public init(today: String) {
        if let month = YearMonth(day: today) {
            self = month
            return
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/Toronto") ?? .gmt
        let parts = calendar.dateComponents([.year, .month], from: Date())
        self.init(year: parts.year ?? 1970, month: parts.month ?? 1)
    }

    public static func < (a: YearMonth, b: YearMonth) -> Bool {
        (a.year, a.month) < (b.year, b.month)
    }

    public var previous: YearMonth {
        month == 1 ? YearMonth(year: year - 1, month: 12) : YearMonth(year: year, month: month - 1)
    }

    public var next: YearMonth {
        month == 12 ? YearMonth(year: year + 1, month: 1) : YearMonth(year: year, month: month + 1)
    }

    /// The `YYYY-MM-DD` of `day` in this month.
    func date(_ day: Int) -> String {
        String(format: "%04d-%02d-%02d", year, month, day)
    }
}

/// One day of the month grid: its `YYYY-MM-DD`, its number, and the meets on it in the order given.
public struct CalendarDay: Sendable, Equatable {
    public let date: String
    public let day: Int
    public let entries: [CalendarEntry]
}

/// The calendar's month view: weeks start on Sunday, the Canadian convention, in French and English.
/// Days are `YYYY-MM-DD` in UTC, as `DateText` reads them.
public enum CalendarMonth {
    /// The days `entry` covers, from its start to its end; only its start day when the end is
    /// missing, malformed or before the start. `nil` when the start is not a real day.
    static func span(_ entry: CalendarEntry) -> (start: String, end: String)? {
        guard let start = entry.startDate, DateText.day(start) != nil else { return nil }
        guard let end = entry.endDate, DateText.day(end) != nil, end >= start else { return (start, start) }
        return (start, end)
    }

    /// The entries the grid cannot place: no start date, or one that is not a real day.
    public static func undated(_ entries: [CalendarEntry]) -> [CalendarEntry] {
        entries.filter { span($0) == nil }
    }

    /// The weeks of `month`, each seven cells from Sunday; `nil` for a cell outside the month. Each
    /// day lists the entries that cover it, in the order of `entries`.
    public static func weeks(_ month: YearMonth, entries: [CalendarEntry]) -> [[CalendarDay?]] {
        let calendar = DateText.utcCalendar
        guard let first = calendar.date(from: DateComponents(year: month.year, month: month.month, day: 1)),
            let count = calendar.range(of: .day, in: .month, for: first)?.count
        else { return [] }
        let spans = entries.compactMap { entry in
            span(entry).map { (entry: entry, start: $0.start, end: $0.end) }
        }
        // `.weekday` is 1 for Sunday.
        var cells: [CalendarDay?] = Array(repeating: nil, count: calendar.component(.weekday, from: first) - 1)
        for day in 1...count {
            let date = month.date(day)
            let on = spans.filter { $0.start <= date && date <= $0.end }.map(\.entry)
            cells.append(CalendarDay(date: date, day: day, entries: on))
        }
        cells += Array(repeating: nil, count: (7 - cells.count % 7) % 7)
        return stride(from: 0, to: cells.count, by: 7).map { Array(cells[$0..<$0 + 7]) }
    }

    /// The months the grid can show: from the earliest dated start's month to the latest end's month,
    /// stretched to include today's month.
    public static func range(_ entries: [CalendarEntry], today: String) -> ClosedRange<YearMonth> {
        let now = YearMonth(today: today)
        let spans = entries.compactMap { span($0) }
        let first = spans.compactMap { YearMonth(day: $0.start) }.min() ?? now
        let last = spans.compactMap { YearMonth(day: $0.end) }.max() ?? now
        return min(first, now)...max(last, now)
    }

    /// The month the grid opens on: today's month when a dated entry falls in it, else the month of
    /// the earliest entry starting after today, else today's month.
    public static func opening(_ entries: [CalendarEntry], today: String) -> YearMonth {
        let now = YearMonth(today: today)
        let spans = entries.compactMap { span($0) }
        let inMonth = spans.contains { span in
            guard let first = YearMonth(day: span.start), let last = YearMonth(day: span.end) else {
                return false
            }
            return first <= now && now <= last
        }
        if inMonth { return now }
        return spans.map(\.start).filter { $0 > today }.min().flatMap { YearMonth(day: $0) } ?? now
    }

    /// The day shown under the grid when none was tapped: the first day with an entry on or after
    /// today, else the first day with an entry; `nil` when no day of the month has one.
    public static func defaultDay(_ weeks: [[CalendarDay?]], today: String) -> String? {
        let days = weeks.joined().compactMap { $0 }.filter { !$0.entries.isEmpty }
        return days.first { $0.date >= today }?.date ?? days.first?.date
    }

    /// The grid's title: "décembre 2026", "December 2026".
    public static func title(_ month: YearMonth, lang: Lang) -> String {
        let calendar = DateText.utcCalendar
        guard let first = calendar.date(from: DateComponents(year: month.year, month: month.month, day: 1))
        else { return "" }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: lang == .fr ? "fr_CA" : "en_CA")
        formatter.calendar = calendar
        formatter.timeZone = .gmt
        formatter.setLocalizedDateFormatFromTemplate("MMMMy")
        return formatter.string(from: first)
    }

    /// The weekday initials from Sunday: D L M M J V S, S M T W T F S.
    public static func weekdayInitials(lang: Lang) -> [String] {
        var calendar = DateText.utcCalendar
        calendar.locale = Locale(identifier: lang == .fr ? "fr_CA" : "en_CA")
        return calendar.veryShortStandaloneWeekdaySymbols
    }
}
