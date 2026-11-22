import Foundation

public enum SortDirection: String, Sendable {
    case asc, desc
}

/// The web's `Intl.Collator(lang, { sensitivity: "base", numeric: true })`.
func collate(_ a: String, _ b: String, lang: Lang) -> ComparisonResult {
    a.compare(
        b, options: [.caseInsensitive, .diacriticInsensitive, .numeric, .widthInsensitive], range: nil,
        locale: Locale(identifier: lang.rawValue))
}

/// -1, 0 or 1 for two comparable values.
private func order<T: Comparable>(_ a: T, _ b: T) -> Int {
    a < b ? -1 : (a > b ? 1 : 0)
}

private func order(_ result: ComparisonResult) -> Int {
    switch result {
    case .orderedAscending: -1
    case .orderedDescending: 1
    case .orderedSame: 0
    }
}

public enum MeetSort: String, Sendable, CaseIterable {
    case dates, name, events, athletes

    public var defaultDirection: SortDirection {
        self == .dates ? .desc : .asc
    }
}

/// A run of meets that start in the same month, as the web's Dates sort shows them
/// (`worker/app/render.ts:393-411`).
public struct MeetMonth: Sendable, Equatable {
    /// "Février 2026", "February 2026"; `nil` for a meet with no valid start date ("Date inconnue").
    public let label: String?
    public let meets: [MeetListItem]
}

public enum MeetList {
    /// The web's meets filters in its order (`worker/app/index.ts:290-301`): the search text on the name
    /// and pool, then the level. `level: nil` (Toutes) keeps every meet; a meet with no level or an
    /// unknown level shows only then.
    public static func filter(_ meets: [MeetListItem], query: String, level: MeetLevel?) -> [MeetListItem] {
        let needle = normalizeName(query)
        let searched =
            needle.isEmpty
            ? meets
            : meets.filter { meet in
                normalizeName(meet.name).contains(needle)
                    || (meet.venue.map { normalizeName($0).contains(needle) } ?? false)
            }
        guard let level else { return searched }
        return searched.filter { $0.level == level }
    }

    public static func sort(
        _ meets: [MeetListItem], by sort: MeetSort, direction: SortDirection, lang: Lang
    ) -> [MeetListItem] {
        meets.sorted { a, b in
            var diff = 0
            switch sort {
            case .name:
                diff = order(collate(a.name, b.name, lang: lang))
            case .dates:
                diff = compareDates(a.startDate, b.startDate, direction)
                if diff != 0 { return diff < 0 }
            case .events:
                diff = order(a.eventCount, b.eventCount)
            case .athletes:
                diff = order(a.athleteCount, b.athleteCount)
            }
            if diff != 0 {
                let signed = direction == .desc && sort != .dates ? -diff : diff
                return signed < 0
            }
            let tie = order(collate(a.name, b.name, lang: lang))
            if tie != 0 { return tie < 0 }
            return a.slug < b.slug
        }
    }

    /// Consecutive meets of `meets` (already sorted by date) grouped by their start month; the web's
    /// `formatMonth` (`worker/i18n.ts:1450-1459`): month and year in fr-CA or en-CA, UTC, first letter
    /// upper case.
    public static func months(_ meets: [MeetListItem], lang: Lang) -> [MeetMonth] {
        var months: [MeetMonth] = []
        for meet in meets {
            let label = YearMonth(day: meet.startDate).map { monthLabel($0, lang: lang) }
            if let last = months.last, last.label == label {
                months[months.count - 1] = MeetMonth(label: label, meets: last.meets + [meet])
            } else {
                months.append(MeetMonth(label: label, meets: [meet]))
            }
        }
        return months
    }

    private static func monthLabel(_ month: YearMonth, lang: Lang) -> String {
        let text = CalendarMonth.title(month, lang: lang)
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    /// A valid start date sorts before none in both directions; two valid dates compare as strings.
    private static func compareDates(_ a: String?, _ b: String?, _ direction: SortDirection) -> Int {
        let aValid = isDate(a)
        let bValid = isDate(b)
        if aValid && !bValid { return -1 }
        if !aValid && bValid { return 1 }
        guard let a, let b, aValid, bValid else { return 0 }
        let diff = order(a, b)
        return direction == .desc ? -diff : diff
    }

    private static func isDate(_ value: String?) -> Bool {
        guard let value else { return false }
        return value.wholeMatch(of: /\d{4}-\d{2}-\d{2}/) != nil
    }
}

public enum EventFilter {
    public static func events(_ events: [EventItem], sex: Sex?) -> [EventItem] {
        guard let sex else { return events }
        return events.filter { $0.sex == sex }
    }
}

public enum ClubSort: String, Sendable, CaseIterable {
    case code, name, athletes, meets

    public var defaultDirection: SortDirection { .asc }
}

public enum ClubList {
    public static func filter(_ clubs: [ClubItem], query: String) -> [ClubItem] {
        let needle = normalizeName(query)
        guard !needle.isEmpty else { return clubs }
        return clubs.filter {
            normalizeName($0.code).contains(needle) || normalizeName($0.name).contains(needle)
        }
    }

    public static func sort(
        _ clubs: [ClubItem], by sort: ClubSort, direction: SortDirection, lang: Lang
    ) -> [ClubItem] {
        clubs.sorted { a, b in
            let diff =
                switch sort {
                case .code: order(collate(a.code, b.code, lang: lang))
                case .name: order(collate(a.name, b.name, lang: lang))
                case .athletes: order(a.athleteCount, b.athleteCount)
                case .meets: order(a.meetCount, b.meetCount)
                }
            if diff != 0 { return (direction == .desc ? -diff : diff) < 0 }
            let tie = order(collate(a.code, b.code, lang: lang))
            if tie != 0 { return tie < 0 }
            return a.id < b.id
        }
    }
}

/// The calendar's sort keys (`CalendarOrder.sort`): Dates keeps the calendar's own order, Level is the
/// section (provincial, regional, other).
public enum CalendarSort: String, Sendable, CaseIterable {
    case dates, name, level

    public var defaultDirection: SortDirection { .asc }
}

public enum CalendarOrder {
    /// Meets still to come (or undated) and past ones, each ascending: dated ones by start date then
    /// page position, undated ones after the dated upcoming ones by position.
    public static func split(
        _ entries: [CalendarEntry], today: String
    ) -> (upcoming: [CalendarEntry], past: [CalendarEntry]) {
        var dated: [CalendarEntry] = []
        var undated: [CalendarEntry] = []
        var past: [CalendarEntry] = []
        for entry in entries {
            if let start = entry.startDate {
                if (entry.endDate ?? start) >= today { dated.append(entry) } else { past.append(entry) }
            } else {
                undated.append(entry)
            }
        }
        dated.sort(by: byStart)
        past.sort(by: byStart)
        undated.sort { $0.position < $1.position }
        return (dated + undated, past)
    }

    /// The entries whose title, place or Sportity code holds `query`, accents and case aside, as
    /// `MeetList.filter`.
    public static func filter(_ entries: [CalendarEntry], query: String) -> [CalendarEntry] {
        let needle = normalizeName(query)
        guard !needle.isEmpty else { return entries }
        return entries.filter { entry in
            [entry.title, entry.place, entry.sportityCode].contains { field in
                field.map { normalizeName($0).contains(needle) } ?? false
            }
        }
    }

    /// One section's entries in `sort` order. Dates ascending is `split`'s order: dated ones by start
    /// date then position, undated ones after them by position; descending reverses the dated ones and
    /// keeps the undated ones last. Name compares titles with the web's collator; Level orders
    /// provincial, regional, then other. For both, descending reverses only the key, and ties keep the
    /// dates ascending order.
    public static func sort(
        _ entries: [CalendarEntry], by sort: CalendarSort, direction: SortDirection, lang: Lang
    ) -> [CalendarEntry] {
        let dated = entries.filter { $0.startDate != nil }.sorted(by: byStart)
        let undated = entries.filter { $0.startDate == nil }.sorted { $0.position < $1.position }
        if sort == .dates {
            return direction == .asc ? dated + undated : Array(dated.reversed()) + undated
        }
        return (dated + undated).enumerated().sorted { a, b in
            let diff =
                sort == .name
                ? order(collate(a.element.title, b.element.title, lang: lang))
                : order(levelRank(a.element.section), levelRank(b.element.section))
            if diff != 0 { return (direction == .desc ? -diff : diff) < 0 }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// Dated entries by start date, then page position.
    private static func byStart(_ a: CalendarEntry, _ b: CalendarEntry) -> Bool {
        let aStart = a.startDate ?? ""
        let bStart = b.startDate ?? ""
        return aStart == bStart ? a.position < b.position : aStart < bStart
    }

    /// Provincial, regional, then other; an unknown section counts as other, as the row's tag shows it.
    private static func levelRank(_ section: CalendarSection) -> Int {
        switch section {
        case .provincial: 0
        case .regional: 1
        case .other, .unknown: 2
        }
    }

    /// Today's date in Toronto (`YYYY-MM-DD`): the calendar is Quebec's, whatever the device's zone.
    public static func torontoToday(_ now: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/Toronto") ?? .gmt
        let parts = calendar.dateComponents([.year, .month, .day], from: now)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}

public enum AthleteSearch {
    public static let minimumLength = 2

    public static func canSearch(_ query: String) -> Bool {
        normalizeName(query).count >= minimumLength
    }
}
