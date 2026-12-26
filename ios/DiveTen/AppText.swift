import DiveTenKit
import Foundation

/// Which language the app shows: the device's (English when it prefers English, else French),
/// French or English.
nonisolated enum LanguageChoice: String, CaseIterable, Sendable {
    case system, fr, en

    var lang: Lang {
        Lang.chosen(rawValue)
    }
}

/// A word of `Localizable.xcstrings`; the key is the case's name. The French and English values
/// reuse the web app's wording (`worker/i18n.ts`, `APP_TEXT`) where the web has the same idea.
nonisolated enum Word: String, CaseIterable, Sendable {
    // Tabs
    case meets, calendar, athletes, clubs, search, settings
    // Loading, errors and the saved copy
    case loading, retry, savedCopy, signIn, close
    // Search and sort
    case searchPlaceholder, seeAll, noResults, resultCountSingle, resultCountPlural
    case sortBy, sortDirection, sortAsc, sortDesc
    case colMeet, colDates, colEvents, colAthletes, colCode, colName, colMeets
    case colTotal, diverCountSingle, diverCountPlural, pairCountSingle, pairCountPlural
    case teamCountSingle, teamCountPlural
    // Compétitions
    case noMeets, noMeetsFound, noDate, originalPdf
    case filterEvents, filterAll, filterGirls, filterBoys, filterMixed, noEventsMatching
    case filterLevel, levelRegional, levelProvincial, levelNational, levelInternational
    case exhibition, exhibitionTitle, visitor, visitorTitle
    case scoreRound, scoreDd, scorePenalty, scorePoints, scoreTotal, scoreRank
    case notPerformed, carried, droppedNote, droppedScore, finalRank, standingsOnlyNote
    // A dive code
    case diveGroup, diveDirection, diveSomersaults, diveTwists, divePosition, diveFlying
    case diveForward, diveBack, diveReverse, diveInward, diveTwisting, diveArmstand
    case diveDdByBoard, diveDdNote, diveTimes, diveBest, diveAverage, diveAllBoards, diveRecordNote
    case diveNeverDone
    // Calendrier
    case calendarEmpty, calendarSeason, calendarSourceLink, calendarUpcoming, calendarPast
    case calendarDateTba, calendarNoUpcoming, calendarSectionProvincial, calendarSectionOther
    case calendarSectionRegional, calendarSportity, calendarLinkInvitation, calendarLinkRegistration
    case calendarLinkResults, calendarLinkSchedule, calendarLinkProgram, calendarLinkEligibility
    case calendarLinkTechnical, calendarLinkDetails
    case calendarView, calendarViewList, calendarViewMonth, calendarSortLevel, calendarPrevMonth
    case calendarNextMonth, calendarMonthEmpty, calendarDayNone, calendarDayOne, calendarDayMany
    case addToCalendar, calendarToday
    // Athlètes
    case searchHint, tooMany, following, follow, unfollow, offlineSearchNote, offlineSearchMissing
    case meetCountSingle, meetCountPlural, privacyNoticeAthlete
    case hideAsk, hideAskNote, hideAskMessage, hideReceived, hideAlready
    case deleteSignIn, deleteSignInMessage, deleteSignInReceived, deleteSignInAlready
    case requestSend, requestUnavailable
    case resultsView, viewByMeet, viewByBoard, bestTotals, shareResult
    case personalBests, bestPerDive, allTime, year, board, noPersonalBests
    case progress, placeTitle, placeClub, placeAgeGroup, placeValue, placeTied, placeScope, placeDives
    case personalBest, personalBestOf, diveCountSingle, diveCountPlural
    case compare, compareWith, compareNote, noResult, seasonBests, medalCounts, noMedals
    case sharedMeets, noSharedMeets
    // Clubs
    case noClubs, clubAthletes, clubMeets, latestMeetLine, followedClubs
    case clubHighlights, clubBestNote, clubAgeGroups, clubAgeGroup, clubSeasons
    case athleteCountSingle, athleteCountPlural
    case medals, medalGold, medalSilver, medalBronze, medalsNote
    // Classement de la saison and the club's best results
    case seasonRanking, seasonRankingNote, noRanking, colSeason, bestInDiveTen, bestInDiveTenNote
    // Réglages
    case language, languageSystem, followedDivers, noFollowed, offline, offlineNote
    case signedInAs, signOut, dataSources, privacy, privacyNotice, privacyPolicy, support
    case signOutConfirm, cancel, rateApp
    // Sign-in
    case signInHint, signInFailed
    // Sample data
    case sampleData, sampleExplore, sampleLeave
}

/// The app's words in one language. Each comes from the table compiled from
/// `Localizable.xcstrings` in that language's folder of the app, so the language chosen in Réglages
/// wins over the device's.
nonisolated struct AppText: Sendable {
    let lang: Lang

    static func of(_ lang: Lang) -> AppText {
        AppText(lang: lang)
    }

    /// The word in this language; its key when the catalog lacks it.
    func callAsFunction(_ word: Word) -> String {
        guard let path = Bundle.main.path(forResource: lang.rawValue, ofType: "lproj"),
            let bundle = Bundle(path: path)
        else { return word.rawValue }
        return bundle.localizedString(forKey: word.rawValue, value: word.rawValue, table: nil)
    }

    /// The word with each `{name}` replaced by its value, like the web's `fmt`.
    func callAsFunction(_ word: Word, _ values: [String: String]) -> String {
        values.reduce(self(word)) { text, pair in
            text.replacingOccurrences(of: "{\(pair.key)}", with: pair.value)
        }
    }

    /// A meet's dates as the web shows them, or "Date inconnue".
    func dates(_ start: String?, _ end: String?) -> String {
        DateText.range(start, end, lang: lang) ?? self(.noDate)
    }

    /// The locale of the app's language, which is not the device's when Réglages sets one.
    var locale: Locale {
        Locale(identifier: lang == .fr ? "fr_CA" : "en_CA")
    }

    /// When a saved copy was saved: the date and the time.
    func dateTime(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateStyle = .long
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }

    /// A day as the web's offline search line writes it (`web/public/app.js:79-82`): "15 novembre
    /// 2026", "November 15, 2026", in the device's time zone.
    func longDate(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateStyle = .long
        formatter.timeStyle = .none
        return formatter.string(from: date)
    }

    /// Points or a total with two decimals, as the web's `toFixed(2)`.
    func points(_ value: Double) -> String {
        String(format: "%.2f", value)
    }

    /// "6 dives": the number of dives a compared total is made of.
    func diveCount(_ dives: Int) -> String {
        self(dives == 1 ? .diveCountSingle : .diveCountPlural, ["count": "\(dives)"])
    }

    /// A search's outcome: "Aucun résultat", "1 résultat" or "4 résultats".
    func resultCount(_ count: Int) -> String {
        switch count {
        case 0: self(.noResults)
        case 1: self(.resultCountSingle)
        default: self(.resultCountPlural, ["count": "\(count)"])
        }
    }

    /// An event's number of entries as the web words it (`worker/app/render.ts`): "3 plongeurs",
    /// "1 duo" for a synchro, "2 équipes" for a team event.
    func entryCount(_ event: EventItem) -> String {
        let (single, plural): (Word, Word) =
            switch event.apparatus {
            case "team": (.teamCountSingle, .teamCountPlural)
            case "synchro_3m", "synchro_10m": (.pairCountSingle, .pairCountPlural)
            default: (.diverCountSingle, .diverCountPlural)
            }
        return event.entryCount == 1 ? self(single) : self(plural, ["count": "\(event.entryCount)"])
    }

    func event(_ event: EventDetail) -> String {
        EventText.label(event, lang: lang)
    }

    func event(_ event: EventItem) -> String {
        EventText.label(event, lang: lang)
    }

    /// The words the catalog lacks, as `<lang>.<key>`. A `-ui-testing` launch asserts it is empty.
    static func missingWords() -> [String] {
        Lang.allCases.flatMap { lang in
            Word.allCases.filter { AppText(lang: lang)($0) == $0.rawValue }
                .map { "\(lang.rawValue).\($0.rawValue)" }
        }
    }

    /// The pages the nightly ingest reads (`src/ingest/source-pages.ts`, `DEFAULT_SOURCE_PAGES`).
    static let sourcePages = [
        "https://www.plongeon.qc.ca/competitions-resultats",
        "https://diving.ca/international-and-national-event-results/",
        "https://diving.ca/provincial-and-local-events/",
    ]
}
