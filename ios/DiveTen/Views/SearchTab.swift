import DiveTenKit
import SwiftUI

/// The sections of Rechercher's results, in their order. "Tout voir" pushes one with all its rows.
enum SearchSection: String, Hashable {
    case athletes, meets, clubs, calendar
}

/// Rechercher, the tab bar's search tab (`RootView`): one field for the whole app, at the bottom of the
/// screen on iPhone. Typing shows the athletes (the API's name search: 2 letters or more, 50 names at
/// most; offline, the diver list kept on the device), then the meets, clubs and calendar meets whose
/// loaded lists match (`MeetList`, `ClubList` and `CalendarOrder` filters, each in its tab's default
/// order). Each section shows its first 5 rows, then "Tout voir (n)" for all. An empty field shows the
/// followed divers and the 2-letter hint; when nothing matches, "Aucun résultat".
struct SearchTab: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    @State private var query = ""
    @State private var athletes = AthleteAnswer(query: "", fetch: .loading)
    @State private var meets: [MeetListItem] = []
    @State private var clubs: [ClubItem] = []
    @State private var calendar: [CalendarEntry] = []
    @State private var followedAttempt = 0
    @State private var searchAttempt = 0

    /// The rows a section shows before "Tout voir".
    private static let shownPerSection = 5

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            List {
                if normalizeName(query).isEmpty {
                    emptyField
                } else {
                    results
                }
            }
            .themedList()
            .accessibilityIdentifier("search.list")
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle(t(.search))
            .toolbarTitleDisplayMode(.inlineLarge)
            .searchable(text: $query, prompt: t(.searchPlaceholder))
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .settingsButton(t)
            .destinations(t)
            .navigationDestination(for: SearchSection.self) { section in
                List {
                    Section {
                        allRows(section)
                    }
                    .surfaceRow()
                }
                .themedList()
                .accessibilityIdentifier("search.all")
                .navigationTitle(title(section))
                .navigationBarTitleDisplayMode(.inline)
            }
            .task(id: "\(model.follows.ids.joined(separator: ","))|\(model.token ?? "")|\(followedAttempt)") {
                await model.refreshFollowed()
            }
            .task(id: "\(query)|\(model.token ?? "")|\(searchAttempt)") {
                await search()
            }
            .task(id: model.token ?? "") {
                await loadLists()
            }
        }
        .task(id: model.token ?? "") {
            await model.refreshDiverIndex()
        }
    }

    // MARK: Empty field

    /// The followed divers, as Athlètes shows them, then the hint.
    @ViewBuilder
    private var emptyField: some View {
        if !model.follows.ids.isEmpty && !model.followedShowsNone {
            Section {
                FetchRows(t: t, fetch: model.followed, retry: { followedAttempt += 1 }) { reply in
                    ForEach(model.shownFollowed(reply), id: \.athlete.id) { item in
                        NavigationLink(value: Destination.athlete(id: item.athlete.id)) {
                            FollowedRow(t: t, item: item)
                        }
                        .accessibilityIdentifier("search.followed")
                    }
                }
            } header: {
                SectionTitle(text: t(.following))
            }
            .surfaceRow()
        }
        Text(t(.searchHint))
            .foregroundStyle(Theme.Palette.textSecondary)
            .accessibilityIdentifier("search.hint")
            .surfaceRow()
    }

    // MARK: Results

    @ViewBuilder
    private var results: some View {
        let foundMeets = matchingMeets
        let foundClubs = matchingClubs
        let foundCalendar = matchingCalendar
        athleteSection
        if !foundMeets.isEmpty {
            Section {
                ForEach(foundMeets.prefix(Self.shownPerSection), id: \.slug) { meetLink($0) }
                seeAll(.meets, count: foundMeets.count)
            } header: {
                SectionTitle(text: t(.meets))
            }
            .surfaceRow()
        }
        if !foundClubs.isEmpty {
            Section {
                ForEach(foundClubs.prefix(Self.shownPerSection), id: \.id) { clubLink($0) }
                seeAll(.clubs, count: foundClubs.count)
            } header: {
                SectionTitle(text: t(.clubs))
            }
            .surfaceRow()
        }
        if !foundCalendar.isEmpty {
            Section {
                ForEach(foundCalendar.prefix(Self.shownPerSection), id: \.position) { entry in
                    CalendarRow(t: t, entry: entry)
                }
                seeAll(.calendar, count: foundCalendar.count)
            } header: {
                SectionTitle(text: t(.calendar))
            }
            .surfaceRow()
        }
        if foundMeets.isEmpty && foundClubs.isEmpty && foundCalendar.isEmpty && athletesFoundNone {
            Text(t(.noResults))
                .foregroundStyle(Theme.Palette.textSecondary)
                .accessibilityIdentifier("search.noResults")
                .surfaceRow()
        }
    }

    /// Athlètes: the hint under 2 letters; else the answer's first 5 names and "Tout voir", under the
    /// offline line when the device's list answered, or the line that says no list is saved. Left out
    /// when the server found no name.
    @ViewBuilder
    private var athleteSection: some View {
        if !AthleteSearch.canSearch(query) {
            Section {
                Text(t(.searchHint))
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .accessibilityIdentifier("search.hint")
            } header: {
                SectionTitle(text: t(.athletes))
            }
            .surfaceRow()
        } else if !serverFoundNoName {
            Section {
                FetchRows(t: t, fetch: athleteFetch, retry: { searchAttempt += 1 }) { answer in
                    if answer.offline == .noList {
                        Text(t(.offlineSearchMissing))
                            .foregroundStyle(Theme.Palette.textSecondary)
                            .accessibilityIdentifier("athletes.offlineMissing")
                    } else {
                        if case .list(let generatedAt) = answer.offline {
                            Text(t(.offlineSearchNote, ["date": t.longDate(generatedAt)]))
                                .font(Theme.TypeScale.note)
                                .foregroundStyle(Theme.Palette.textSecondary)
                                .accessibilityIdentifier("athletes.offlineNote")
                        }
                        ForEach(answer.reply.athletes.prefix(Self.shownPerSection), id: \.id) { athleteLink($0) }
                        seeAll(.athletes, count: answer.reply.athletes.count)
                    }
                }
            } header: {
                SectionTitle(text: t(.athletes))
            }
            .surfaceRow()
        }
    }

    /// The athletes' answer for the query in the field; loading while the last answer is for another.
    private var athleteFetch: Fetch<AthleteSearchAnswer> {
        athletes.query == query ? athletes.fetch : .loading
    }

    /// The server answered with no name: Athlètes is left out.
    private var serverFoundNoName: Bool {
        guard case .loaded(let answer, _) = athleteFetch else { return false }
        return answer.offline == nil && answer.reply.athletes.isEmpty
    }

    /// The athletes add no result: under 2 letters, or an answer with no name (the server's, or the
    /// device's list offline). Loading, an error and a missing list do not count.
    private var athletesFoundNone: Bool {
        guard AthleteSearch.canSearch(query) else { return true }
        guard case .loaded(let answer, _) = athleteFetch else { return false }
        return answer.offline != .noList && answer.reply.athletes.isEmpty
    }

    private var matchingMeets: [MeetListItem] {
        MeetList.sort(
            MeetList.filter(meets, query: query, level: nil), by: .dates,
            direction: MeetSort.dates.defaultDirection, lang: t.lang)
    }

    private var matchingClubs: [ClubItem] {
        ClubList.sort(
            ClubList.filter(clubs, query: query), by: .code, direction: ClubSort.code.defaultDirection,
            lang: t.lang)
    }

    private var matchingCalendar: [CalendarEntry] {
        let split = CalendarOrder.split(CalendarOrder.filter(calendar, query: query), today: model.today)
        return split.upcoming + split.past
    }

    // MARK: Rows

    private func athleteLink(_ athlete: AthleteSearchItem) -> some View {
        NavigationLink(value: Destination.athlete(id: athlete.id)) {
            Text(verbatim: athlete.club.map { "\(athlete.name) · \($0)" } ?? athlete.name)
        }
        .accessibilityIdentifier("athletes.result")
    }

    private func meetLink(_ meet: MeetListItem) -> some View {
        NavigationLink(value: Destination.meet(slug: meet.slug)) {
            MeetRow(t: t, meet: meet)
        }
        .accessibilityIdentifier("search.meet")
    }

    private func clubLink(_ club: ClubItem) -> some View {
        NavigationLink(value: Destination.club(id: club.id)) {
            ClubRow(t: t, club: club)
        }
        .accessibilityIdentifier("search.club")
    }

    /// "Tout voir (n)" under a section with more than 5 rows.
    @ViewBuilder
    private func seeAll(_ section: SearchSection, count: Int) -> some View {
        if count > Self.shownPerSection {
            NavigationLink(value: section) {
                Text(t(.seeAll, ["count": "\(count)"]))
                    .foregroundStyle(Theme.Palette.brand)
            }
            .accessibilityIdentifier("search.seeAll.\(section.rawValue)")
        }
    }

    /// Every row of one section, for "Tout voir".
    @ViewBuilder
    private func allRows(_ section: SearchSection) -> some View {
        switch section {
        case .athletes:
            if case .loaded(let answer, _) = athleteFetch {
                ForEach(answer.reply.athletes, id: \.id) { athleteLink($0) }
                if answer.reply.hasMore {
                    Text(t(.tooMany))
                        .font(Theme.TypeScale.note)
                        .foregroundStyle(Theme.Palette.textSecondary)
                }
            }
        case .meets:
            ForEach(matchingMeets, id: \.slug) { meetLink($0) }
        case .clubs:
            ForEach(matchingClubs, id: \.id) { clubLink($0) }
        case .calendar:
            ForEach(matchingCalendar, id: \.position) { entry in
                CalendarRow(t: t, entry: entry)
            }
        }
    }

    private func title(_ section: SearchSection) -> String {
        switch section {
        case .athletes: t(.athletes)
        case .meets: t(.meets)
        case .clubs: t(.clubs)
        case .calendar: t(.calendar)
        }
    }

    // MARK: Loading

    /// Loads the meets, clubs and calendar one after the other, as their tabs do (offline, the kept
    /// copies). A list that fails stays empty here; its own tab shows the error.
    private func loadLists() async {
        if case .loaded(let reply, _)? = await model.fetch({ try await $0.meets() }) { meets = reply.meets }
        if case .loaded(let reply, _)? = await model.fetch({ try await $0.clubs() }) { clubs = reply.clubs }
        if case .loaded(let reply, _)? = await model.fetch({ try await $0.calendar() }) {
            calendar = reply.entries
        }
    }

    /// Asks for names once typing has paused for 0.3 s (`APIClient.searchAthletes`, which reads the
    /// device's diver list offline).
    private func search() async {
        let asked = query
        guard AthleteSearch.canSearch(asked) else { return }
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled, let next = await model.fetch({ try await $0.searchAthletes(asked) }) else {
            return
        }
        athletes = AthleteAnswer(query: asked, fetch: next)
    }
}

/// The athletes' answer and the query it is for, so an answer for an older query never shows.
private struct AthleteAnswer {
    let query: String
    let fetch: Fetch<AthleteSearchAnswer>
}
