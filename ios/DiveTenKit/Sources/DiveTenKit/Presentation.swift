import Foundation

/// The dives page's greyed scores (`worker/app/render.ts:809-813`), with the panel rules of
/// `src/domain/scoring.ts:9-38`.
public enum Scores {
    /// Indexes of the judges' scores that do not count. A rip contest counts every score, a
    /// synchro panel drops within its groups, any other panel drops at each end. Empty when the
    /// panel size has no rule.
    public static func dropped(_ scores: [Double], apparatus: String?) -> Set<Int> {
        switch apparatus ?? "" {
        case "rip":
            return []
        case "synchro_3m", "synchro_10m":
            return synchroDropped(scores) ?? []
        default:
            return panelDropped(scores) ?? []
        }
    }

    /// 2 and 3 judges all count, 5 drop one at each end, 7 drop two (`droppedScoreIndexes`).
    static func panelDropped(_ scores: [Double]) -> Set<Int>? {
        let drop: Int
        switch scores.count {
        case 2, 3: drop = 0
        case 5: drop = 1
        case 7: drop = 2
        default: return nil
        }
        var dropped = Set<Int>()
        dropEnds(scores, from: 0, to: scores.count, drop: drop, into: &dropped)
        return dropped
    }

    /// 9 judges: 1–4 and 5–9 each drop their lowest and highest. 7 judges: 1–2 count, 3–7 drop
    /// their lowest and highest (`droppedSynchroScoreIndexes`).
    static func synchroDropped(_ scores: [Double]) -> Set<Int>? {
        let groups: [(from: Int, to: Int, drop: Int)]
        switch scores.count {
        case 9: groups = [(0, 4, 1), (4, 9, 1)]
        case 7: groups = [(0, 2, 0), (2, 7, 1)]
        default: return nil
        }
        var dropped = Set<Int>()
        for group in groups {
            dropEnds(scores, from: group.from, to: group.to, drop: group.drop, into: &dropped)
        }
        return dropped
    }

    /// Adds the indexes of the `drop` lowest and `drop` highest scores in `from..<to`. Equal scores
    /// sort by judge, as the web sorts them (`src/domain/scoring.ts:57-72`).
    private static func dropEnds(
        _ scores: [Double], from: Int, to: Int, drop: Int, into dropped: inout Set<Int>
    ) {
        let order = (from..<to).sorted { a, b in
            scores[a] != scores[b] ? scores[a] < scores[b] : a < b
        }
        for i in 0..<drop {
            dropped.insert(order[i])
            dropped.insert(order[order.count - 1 - i])
        }
    }
}

/// A meet's events on one board, in booklet order.
public struct BoardGroup: Sendable, Equatable {
    /// `nil`: the "Autres" group, which also takes boards this version does not know.
    public let apparatus: String?
    public let events: [EventItem]
}

/// A diver's best printed total on one board in one age group (`worker/app/render.ts:1196-1224`).
public struct BestTotal: Sendable, Equatable {
    public let apparatus: String
    /// The board, then " · " and the cleaned age group when it is not empty: "3 m · 13-14".
    public let label: String
    public let result: AthleteResult
}

/// A diver's results on one board, newest meet first.
public struct BoardResults: Sendable, Equatable {
    /// `nil`: the "Autres" group, which also takes boards this version does not know.
    public let apparatus: String?
    public let results: [AthleteResult]
}

/// The web's event words (`worker/i18n.ts:603-698`): board names, round names, the composed event
/// name, and the meet page's board order (`worker/app/render.ts:51-62`).
public enum EventText {
    /// Boards in the meet page's order; `nil` is "Autres".
    public static let boardOrder: [String?] = [
        "1m", "3m", "platform", "synchro_3m", "synchro_10m", "team", "handstand", "high_diving", "rip", nil,
    ]

    /// A no-break space keeps a height and its `m` on one line.
    public static func board(_ apparatus: String?, lang: Lang) -> String {
        let fr = lang == .fr
        switch apparatus ?? "" {
        case "1m": return "1\u{00A0}m"
        case "3m": return "3\u{00A0}m"
        case "platform": return fr ? "Plate-forme" : "Platform"
        case "synchro_3m": return "Synchro 3\u{00A0}m"
        case "synchro_10m": return "Synchro 10\u{00A0}m"
        case "team": return fr ? "Équipe" : "Team"
        case "handstand": return fr ? "Équilibre" : "Handstand"
        case "high_diving": return fr ? "Haut vol" : "High diving"
        case "rip": return fr ? "Concours de rip" : "Rip contest"
        default: return fr ? "Autres" : "Other"
        }
    }

    public static func round(_ round: String?, lang: Lang) -> String? {
        let fr = lang == .fr
        switch round ?? "" {
        case "prelim": return fr ? "Préliminaires" : "Prelims"
        case "semi": return fr ? "Demi-finale" : "Semifinal"
        case "final": return fr ? "Finale" : "Final"
        case "repechage": return fr ? "Repêchage" : "Repechage"
        default: return nil
        }
    }

    public static func label(_ event: EventDetail, lang: Lang) -> String {
        label(
            title: event.title, sex: event.sex, ageGroup: event.ageGroup, apparatus: event.apparatus,
            round: event.round, lang: lang)
    }

    public static func label(_ event: EventItem, lang: Lang) -> String {
        label(
            title: event.title, sex: event.sex, ageGroup: event.ageGroup, apparatus: event.apparatus,
            round: event.round, lang: lang)
    }

    /// The web's `eventLabel`: the sex word, age group, board and round, or the booklet's title when
    /// the board is unknown, or when the event has no round and no sex word (a team, the handstand
    /// event and high diving print no round).
    static func label(
        title: String, sex: Sex?, ageGroup: String, apparatus: String?, round: String?, lang: Lang
    ) -> String {
        guard let apparatus, boardOrder.contains(apparatus) else { return title }
        var sexWord = sexPrefix(title, lang: lang) ?? ""
        if sexWord.isEmpty, let sex { sexWord = sexFallback(sex, lang: lang) }
        let roundless = ["team", "handstand", "high_diving"].contains(apparatus)
        let roundWord = Self.round(round, lang: lang) ?? ""
        if roundWord.isEmpty && !roundless && sexWord.isEmpty { return title }
        let group = cleanAgeGroup(ageGroup, lang: lang)
        let boardWord = board(apparatus, lang: lang)
        // French puts the sex after the noun: `Équipe mixte`, `Mixed Team`.
        let parts =
            apparatus == "team" && lang == .fr
            ? [boardWord, sexWord.lowercased(), group, roundWord]
            : [sexWord, group, boardWord, roundWord]
        return parts.filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// A meet's events by board in `boardOrder`, each keeping the booklet's order.
    public static func groups(_ events: [EventItem]) -> [BoardGroup] {
        var byBoard: [String: [EventItem]] = [:]
        var other: [EventItem] = []
        for event in events {
            if let apparatus = event.apparatus, boardOrder.contains(apparatus) {
                byBoard[apparatus, default: []].append(event)
            } else {
                other.append(event)
            }
        }
        return boardOrder.compactMap { board -> BoardGroup? in
            let events = board.map { byBoard[$0] ?? [] } ?? other
            return events.isEmpty ? nil : BoardGroup(apparatus: board, events: events)
        }
    }

    /// A diver's best total on each board and age group, as the athlete page's "Best totals"
    /// (`worker/app/render.ts:1196-1224`): exhibition, team and boardless results are skipped.
    public static func bestTotals(_ results: [AthleteResult], lang: Lang) -> [BestTotal] {
        struct Best {
            let apparatus: String
            let ageGroup: String
            var result: AthleteResult
        }
        var order: [String] = []
        var best: [String: Best] = [:]
        for result in results {
            guard result.entry.status != .exhibition, let apparatus = result.event.apparatus,
                apparatus != "team"
            else { continue }
            let ageGroup = cleanAgeGroup(result.event.ageGroup, lang: lang)
            let key = "\(apparatus)|\(normalizeName(ageGroup))"
            if let kept = best[key] {
                let higher = result.entry.total > kept.result.entry.total
                let newer =
                    result.entry.total == kept.result.entry.total
                    && (result.meet.startDate ?? "") > (kept.result.meet.startDate ?? "")
                if higher || newer { best[key]?.result = result }
            } else {
                order.append(key)
                best[key] = Best(apparatus: apparatus, ageGroup: ageGroup, result: result)
            }
        }
        func boardIndex(_ apparatus: String) -> Int {
            boardOrder.firstIndex(of: apparatus) ?? boardOrder.firstIndex(of: nil) ?? boardOrder.count
        }
        return order.compactMap { best[$0] }
            .sorted { a, b in
                let ai = boardIndex(a.apparatus)
                let bi = boardIndex(b.apparatus)
                if ai != bi { return ai < bi }
                let group = collate(a.ageGroup, b.ageGroup, lang: lang)
                if group != .orderedSame { return group == .orderedAscending }
                return a.apparatus < b.apparatus
            }
            .map { entry in
                let label = [board(entry.apparatus, lang: lang), entry.ageGroup]
                    .filter { !$0.isEmpty }.joined(separator: " · ")
                return BestTotal(apparatus: entry.apparatus, label: label, result: entry.result)
            }
    }

    /// A diver's results by board in `boardOrder`, each keeping the reply's order (newest meet first).
    public static func boards(_ results: [AthleteResult]) -> [BoardResults] {
        var byBoard: [String: [AthleteResult]] = [:]
        var other: [AthleteResult] = []
        for result in results {
            if let apparatus = result.event.apparatus, boardOrder.contains(apparatus) {
                byBoard[apparatus, default: []].append(result)
            } else {
                other.append(result)
            }
        }
        return boardOrder.compactMap { board -> BoardResults? in
            let results = board.map { byBoard[$0] ?? [] } ?? other
            return results.isEmpty ? nil : BoardResults(apparatus: board, results: results)
        }
    }

    private struct SexWord: Sendable {
        let words: [String]
        let fr: String
        let en: String
    }

    /// The title words of `SEX_PREFIXES` (`worker/i18n.ts:603-610`), lower case.
    private static let sexWords = [
        SexWord(words: ["filles", "girls"], fr: "Filles", en: "Girls"),
        SexWord(words: ["garçons", "garcons", "boys"], fr: "Garçons", en: "Boys"),
        SexWord(words: ["femmes", "womens", "women"], fr: "Femmes", en: "Women"),
        SexWord(words: ["hommes", "mens", "men"], fr: "Hommes", en: "Men"),
        SexWord(words: ["mixte", "mixed"], fr: "Mixte", en: "Mixed"),
        SexWord(words: ["gender inclusive"], fr: "Inclusif", en: "Gender inclusive"),
    ]

    /// The sex word the title starts with, as a whole word, ignoring case.
    private static func sexPrefix(_ title: String, lang: Lang) -> String? {
        let text = title.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
        for sex in sexWords {
            for word in sex.words where startsWithWord(text, word) {
                return lang == .fr ? sex.fr : sex.en
            }
        }
        return nil
    }

    private static func startsWithWord(_ text: String, _ word: String) -> Bool {
        guard text.hasPrefix(word) else { return false }
        guard let next = text.dropFirst(word.count).first else { return true }
        return !(next.isLetter || next.isNumber || next == "_")
    }

    /// `SEX_FALLBACK` (`worker/i18n.ts:612-616`).
    private static func sexFallback(_ sex: Sex, lang: Lang) -> String {
        let fr = lang == .fr
        switch sex {
        case .female: return fr ? "Femmes" : "Women"
        case .male: return fr ? "Hommes" : "Men"
        case .mixed: return fr ? "Mixte" : "Mixed"
        case .unknown: return ""
        }
    }

    /// The age group without `- Groupe`, with `Other`/`Autre` in the page's language, one space
    /// between words (`worker/i18n.ts:684-688`).
    public static func cleanAgeGroup(_ ageGroup: String, lang: Lang) -> String {
        ageGroup
            .replacing(/\s*-\s*Groupe?\b/.ignoresCase(), with: "", maxReplacements: 1)
            .replacing(/\b(?:Other|Autre)\b/.ignoresCase(), with: lang == .fr ? "Autre" : "Other")
            .replacing(/\s+/, with: " ")
            .trimmingCharacters(in: .whitespaces)
    }
}

/// The web's dates (`formatDateRange`, `worker/i18n.ts:706-732`): one day or a range in fr-CA or
/// en-CA words, from `YYYY-MM-DD` days in UTC. `nil` stands for "Date inconnue": no date, a malformed
/// date, or a range that runs backwards.
public enum DateText {
    public static func range(_ start: String?, _ end: String?, lang: Lang) -> String? {
        if start == nil && end == nil { return nil }
        let startDay = day(start)
        let endDay = day(end)
        if start != nil && startDay == nil { return nil }
        if end != nil && endDay == nil { return nil }
        let locale = Locale(identifier: lang == .fr ? "fr_CA" : "en_CA")
        switch (startDay, endDay) {
        case let (first?, last?) where first > last:
            return nil
        case let (first?, last?) where first < last:
            let formatter = DateIntervalFormatter()
            formatter.locale = locale
            formatter.calendar = utcCalendar
            formatter.timeZone = .gmt
            formatter.dateStyle = .long
            formatter.timeStyle = .none
            return formatter.string(from: first, to: last)
        case let (first?, _):
            return single(first, locale: locale)
        case let (nil, last?):
            return single(last, locale: locale)
        case (nil, nil):
            return nil
        }
    }

    static var utcCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }

    private static func single(_ date: Date, locale: Locale) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = utcCalendar
        formatter.timeZone = .gmt
        formatter.dateStyle = .long
        formatter.timeStyle = .none
        return formatter.string(from: date)
    }

    /// A `YYYY-MM-DD` day at midnight UTC; `nil` when malformed or not a real day.
    static func day(_ text: String?) -> Date? {
        guard let text, let match = text.wholeMatch(of: /(\d{4})-(\d{2})-(\d{2})/),
            let year = Int(match.1), let month = Int(match.2), let dayOfMonth = Int(match.3)
        else { return nil }
        let calendar = utcCalendar
        guard let date = calendar.date(from: DateComponents(year: year, month: month, day: dayOfMonth))
        else { return nil }
        let back = calendar.dateComponents([.year, .month, .day], from: date)
        return back.year == year && back.month == month && back.day == dayOfMonth ? date : nil
    }
}

/// A meet's first and last day, for the phone's calendar: calendar days with no time zone. `nil`
/// exactly where `DateText.range` shows "Date inconnue".
public struct MeetDays: Equatable, Sendable {
    public let first: DateComponents
    public let last: DateComponents

    public init?(start: String?, end: String?) {
        guard let firstDay = DateText.day(start ?? end), let lastDay = DateText.day(end ?? start),
            firstDay <= lastDay
        else { return nil }
        first = DateText.utcCalendar.dateComponents([.year, .month, .day], from: firstDay)
        last = DateText.utcCalendar.dateComponents([.year, .month, .day], from: lastDay)
    }
}

/// The calendar page's links, as the web shows them (`worker/i18n.ts`, `calendarLinkKind` and
/// `calendarLinkLabel`).
public enum CalendarLinks {
    public enum Kind: Sendable {
        case invitation, registration, results, schedule, program, eligibility, technical, details, other
    }

    /// The kinds by the leading words of a label, folded as `kind(_:lang:)` folds it. `prefix`: a
    /// longer label that starts with the words and a space matches too; without it only the whole
    /// label does, so "Résultats finaux" stays as printed. Same table as the web's.
    private static let kinds: [(words: String, prefix: Bool, kind: Kind)] = [
        ("invitation", false, .invitation),
        ("formulaire d'inscription", false, .registration),
        ("resultats", false, .results),
        ("horaire", true, .schedule),
        ("programme officiel", true, .program),
        ("liste d'eligibilite", true, .eligibility),
        ("devis technique", true, .technical),
        ("details", true, .details),
    ]

    /// The kind whose word a link shows in `lang`, or `.other` when it shows its label as printed:
    /// a label with no kind, and in French a label longer than its kind's words ("Horaire
    /// préliminaire des épreuves").
    public static func kind(_ label: String, lang: Lang) -> Kind {
        let key = label.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
            .replacingOccurrences(of: "’", with: "'")
            .folding(options: .diacriticInsensitive, locale: nil)
        for entry in kinds {
            if key == entry.words { return entry.kind }
            if entry.prefix, key.hasPrefix(entry.words + " ") { return lang == .fr ? .other : entry.kind }
        }
        return .other
    }

    /// `https`, or `http` on this machine only.
    public static func isSafe(_ url: String) -> Bool {
        guard let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased() else { return false }
        if scheme == "https" { return true }
        guard scheme == "http", let host = parsed.host()?.lowercased() else { return false }
        return host == "127.0.0.1" || host == "localhost"
    }
}
