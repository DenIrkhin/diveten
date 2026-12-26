import DiveTenKit
import OSLog
import SwiftUI
import UIKit

/// The sections of Rechercher's results, in their order. "Tout voir" pushes one with all its rows.
enum SearchSection: String, Hashable {
    case athletes, meets, clubs, calendar
}

/// Rechercher, the tab bar's search tab (`RootView`): one field for the whole app, at the bottom of the
/// screen on iPhone. Typing shows the athletes (the API's name search: 2 letters or more, 50 names at
/// most; offline, the diver list kept on the device), then the meets, clubs and calendar meets whose
/// loaded lists match (`MeetList`, `ClubList` and `CalendarOrder` filters, each in its tab's default
/// order). Each section shows its first 5 rows, then "Tout voir (n)" for all. An empty field shows the
/// followed divers, the followed clubs and the 2-letter hint. When nothing matches, "Aucun résultat" shows once the three
/// lists have loaded; before that a loading row, and for a list that failed its error with Réessayer.
/// A pull down or a return to the app reloads the followed divers and the lists. VoiceOver says how
/// many rows a search found once every section has answered (`outcome`).
struct SearchTab: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let searchRequest: Int
    @State private var isSearchPresented = false
    @State private var openedRequest = 0
    @State private var query = ""
    @State private var athletes = AthleteAnswer(query: "", fetch: .loading)
    @State private var meets: Fetch<MeetsReply> = .loading
    @State private var clubs: Fetch<ClubsReply> = .loading
    @State private var calendar: Fetch<CalendarReply> = .loading
    @State private var followedAttempt = 0
    @State private var searchAttempt = 0

    /// The rows a section shows before "Tout voir".
    private static let shownPerSection = 5

    init(t: AppText, searchRequest: Int) {
        self.t = t
        self.searchRequest = searchRequest
    }

    var body: some View {
        DestinationStack {
            List {
                if normalizeName(query).isEmpty {
                    emptyField
                } else {
                    results
                }
            }
            .themedList()
            .accessibilityIdentifier("search.list")
            .refreshable { await reload() }
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle(t(.search))
            .toolbarTitleDisplayMode(.inlineLarge)
            .searchable(text: $query, isPresented: $isSearchPresented, prompt: t(.searchPlaceholder))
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
            .task(id: "\(model.followsStamp)|\(model.token ?? "")|\(followedAttempt)") {
                // A query hides the followed rows: their error is said when the field empties.
                if normalizeName(query).isEmpty {
                    await model.refreshFollowed(saying: t)
                } else {
                    await model.refreshFollowed()
                }
            }
            .onChange(of: outcome) { _, outcome in
                if let outcome { model.announce(outcome) }
            }
            .onChange(of: normalizeName(query).isEmpty) { _, empty in
                if empty { model.announceError(model.followedErrorShown, in: t) }
            }
            .task(id: "\(query)|\(model.token ?? "")|\(model.province.rawValue)|\(searchAttempt)") {
                await search()
            }
            // Another province: its own names and lists, never the last one's kept rows.
            .onChange(of: model.province) {
                athletes = AthleteAnswer(query: "", fetch: .loading)
                meets = .loading
                clubs = .loading
                calendar = .loading
            }
            .task(id: "\(model.token ?? "")|\(model.province.rawValue)") {
                await loadLists()
            }
            .reloadOnReturn { await reload() }
            // Athlètes' Rechercher button: open the field once per press, also when this tab is built by it.
            .task(id: searchRequest) {
                guard searchRequest > openedRequest else { return }
                openedRequest = searchRequest
                // The field opens only once the tab is on screen.
                try? await Task.sleep(for: .milliseconds(400))
                guard !Task.isCancelled else { return }
                isSearchPresented = true
                // On iPad the field stays minimized behind the magnifier; its UIKit controller opens it.
                await SearchFieldOpener.open()
            }
        }
        .task(id: "\(model.token ?? "")|\(model.province.rawValue)") {
            await model.refreshDiverIndex()
        }
    }

    // MARK: Empty field

    /// The followed divers and clubs, as Athlètes shows them, then the hint.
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
        FollowedClubsSection(t: t, rowIdentifier: "search.followedClub") { followedAttempt += 1 }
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
        let nothingFound = foundMeets.isEmpty && foundClubs.isEmpty && foundCalendar.isEmpty && athletesFoundNone
        let listsLoading = Self.isLoading(meets) || Self.isLoading(clubs) || Self.isLoading(calendar)
        let listsError = Self.error(meets) ?? Self.error(clubs) ?? Self.error(calendar)
        if nothingFound && listsLoading {
            ProgressView(t(.loading))
                .tint(Theme.Palette.brand)
                .accessibilityIdentifier("search.listsLoading")
                .surfaceRow()
        }
        if let listsError {
            Section {
                Text(listsError.message(t.lang))
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .accessibilityIdentifier("search.listsError")
                Button(t(.retry)) { retryLists() }
                    .frame(minHeight: 44)
                    .foregroundStyle(Theme.Palette.brand)
                    .accessibilityIdentifier("search.listsRetry")
            }
            .surfaceRow()
        }
        if nothingFound && !listsLoading && listsError == nil {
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
                FetchRows(
                    t: t, fetch: athleteFetch,
                    retry: {
                        // Loading again, so that the same error is said again.
                        athletes = AthleteAnswer(query: "", fetch: .loading)
                        searchAttempt += 1
                    }
                ) { answer in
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

    /// What VoiceOver says about the results on screen: "4 résultats" or "Aucun résultat", after the
    /// error or the missing-list line when a section shows one, and that alone when nothing else was
    /// found. `nil` with an empty field and while a section loads.
    private var outcome: String? {
        guard !normalizeName(query).isEmpty, !Self.isLoading(meets), !Self.isLoading(clubs),
            !Self.isLoading(calendar)
        else { return nil }
        var problem = (Self.error(meets) ?? Self.error(clubs) ?? Self.error(calendar))?.message(t.lang)
        var count = matchingMeets.count + matchingClubs.count + matchingCalendar.count
        if AthleteSearch.canSearch(query) {
            switch athleteFetch {
            case .loading: return nil
            case .failed(let error): problem = error.message(t.lang)
            case .loaded(let answer, _):
                count += answer.reply.athletes.count
                if answer.offline == .noList { problem = t(.offlineSearchMissing) }
            }
        }
        if let problem, count == 0 { return problem }
        return [problem, t.resultCount(count)].compactMap { $0 }.joined(separator: " ")
    }

    private var matchingMeets: [MeetListItem] {
        guard case .loaded(let reply, _) = meets else { return [] }
        return MeetList.sort(
            MeetList.filter(reply.meets, query: query, level: nil), by: .dates,
            direction: MeetSort.dates.defaultDirection, lang: t.lang)
    }

    private var matchingClubs: [ClubItem] {
        guard case .loaded(let reply, _) = clubs else { return [] }
        return ClubList.sort(
            ClubList.filter(reply.clubs, query: query), by: .code, direction: ClubSort.code.defaultDirection,
            lang: t.lang)
    }

    private var matchingCalendar: [CalendarEntry] {
        guard case .loaded(let reply, _) = calendar else { return [] }
        let split = CalendarOrder.split(CalendarOrder.filter(reply.entries, query: query), today: model.today)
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
    /// copies): all three, or with `onlyLoading` those still loading (Réessayer). A loaded list keeps
    /// its rows when a new load fails.
    private func loadLists(onlyLoading: Bool = false) async {
        if !onlyLoading || Self.isLoading(meets), let next = await model.fetch({ try await $0.meets() }) {
            meets = Self.kept(meets, next)
        }
        if !onlyLoading || Self.isLoading(clubs), let next = await model.fetch({ try await $0.clubs() }) {
            clubs = Self.kept(clubs, next)
        }
        if !onlyLoading || Self.isLoading(calendar), let next = await model.fetch({ try await $0.calendar() }) {
            calendar = Self.kept(calendar, next)
        }
    }

    /// Réessayer under the lists' error: asks again for the lists that failed.
    private func retryLists() {
        if Self.error(meets) != nil { meets = .loading }
        if Self.error(clubs) != nil { clubs = .loading }
        if Self.error(calendar) != nil { calendar = .loading }
        Task { await loadLists(onlyLoading: true) }
    }

    /// A pull down or a return to the app: the followed divers and the three lists again.
    private func reload() async {
        await model.refreshFollowed(keepingLoaded: true)
        await loadLists()
    }

    /// A list after a finished load: the new reply or error, but a loaded list keeps its rows when the
    /// new load fails.
    private static func kept<T: Sendable>(_ current: Fetch<T>, _ next: Fetch<T>) -> Fetch<T> {
        if case .failed = next, case .loaded = current { return current }
        return next
    }

    private static func isLoading<T: Sendable>(_ fetch: Fetch<T>) -> Bool {
        guard case .loading = fetch else { return false }
        return true
    }

    private static func error<T: Sendable>(_ fetch: Fetch<T>) -> APIError? {
        guard case .failed(let error) = fetch else { return nil }
        return error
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

/// Opens Rechercher's field with the keyboard through the UIKit search controller behind
/// `.searchable`. iPadOS shows the field minimized as the magnifier at the top right, and setting
/// `isPresented` leaves it there; activating the controller opens it, as a tap on the magnifier does.
/// On iPhone the field is already open. Does nothing when no search controller is on screen.
@MainActor
private enum SearchFieldOpener {
    static func open() async {
        guard let search = visibleSearchController() else {
            log("controller=none")
            return
        }
        // Marked active but still minimized: start over so UIKit expands it.
        if search.isActive && search.searchBar.window == nil { search.isActive = false }
        if !search.isActive { search.isActive = true }
        // Lets the field finish expanding before it takes the keyboard.
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        let focused = search.searchBar.searchTextField.becomeFirstResponder()
        log("controller=found active=\(search.isActive) inWindow=\(search.searchBar.window != nil) focused=\(focused)")
    }

    /// The search controller of the screen on top of the key window; the app has one, Rechercher's.
    private static func visibleSearchController() -> UISearchController? {
        let window = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)
        var pending = [window?.rootViewController].compactMap { $0 }
        while let controller = pending.popLast() {
            if controller.viewIfLoaded?.window != nil, let search = controller.navigationItem.searchController {
                return search
            }
            pending.append(contentsOf: controller.children)
            if let presented = controller.presentedViewController { pending.append(presented) }
        }
        return nil
    }

    private static func log(_ message: String) {
        #if DEBUG
        Logger(subsystem: "diveten.search", category: "opener").notice("\(message, privacy: .public)")
        #endif
    }
}
