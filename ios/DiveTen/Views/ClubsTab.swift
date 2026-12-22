import DiveTenKit
import SwiftUI

/// Clubs: the clubs with a sort menu, using the web's rules (`ClubList`; `worker/app/render.ts:488-580`).
/// A row opens the club. Rechercher finds a club by its code or name.
struct ClubsTab: View {
    let t: AppText

    var body: some View {
        NavigationStack {
            RemoteContent(t: t, load: { try await $0.clubs() }) { reply in
                ClubsList(t: t, clubs: reply.clubs)
            }
            .navigationTitle(t(.clubs))
            .toolbarTitleDisplayMode(.inlineLarge)
            .destinations(t)
            .settingsButton(t)
        }
    }
}

private struct ClubsList: View {
    private let t: AppText
    private let clubs: [ClubItem]
    @State private var sort: ClubSort = .code
    @State private var direction: SortDirection = ClubSort.code.defaultDirection

    init(t: AppText, clubs: [ClubItem]) {
        self.t = t
        self.clubs = clubs
    }

    var body: some View {
        let shown = ClubList.sort(clubs, by: sort, direction: direction, lang: t.lang)
        List {
            if shown.isEmpty {
                Text(t(.noClubs))
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .surfaceRow()
            }
            ForEach(shown, id: \.id) { club in
                NavigationLink(value: Destination.club(id: club.id)) {
                    ClubRow(t: t, club: club)
                }
                .accessibilityIdentifier("clubs.row")
            }
            .surfaceRow()
        }
        .themedList()
        .accessibilityIdentifier("clubs.list")
        .onChange(of: sort) { _, newSort in
            direction = newSort.defaultDirection
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Picker(t(.sortBy), selection: $sort) {
                        Text(t(.colCode)).tag(ClubSort.code)
                        Text(t(.colName)).tag(ClubSort.name)
                        Text(t(.colAthletes)).tag(ClubSort.athletes)
                        Text(t(.colMeets)).tag(ClubSort.meets)
                    }
                    Picker(t(.sortDirection), selection: $direction) {
                        Text(t(.sortAsc)).tag(SortDirection.asc)
                        Text(t(.sortDesc)).tag(SortDirection.desc)
                    }
                } label: {
                    Label(t(.sortBy), systemImage: "arrow.up.arrow.down")
                }
                .accessibilityIdentifier("clubs.sort")
            }
        }
    }
}

/// One club: code, name, then the athletes and meets counts.
struct ClubRow: View {
    let t: AppText
    let club: ClubItem

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            CapsuleTag(text: club.code)
            Text(club.name)
                .font(Theme.TypeScale.rowTitle)
            Text(verbatim: "\(t(.colAthletes)) \(club.athleteCount) · \(t(.colMeets)) \(club.meetCount)")
                .font(Theme.TypeScale.note)
                .foregroundStyle(Theme.Palette.textSecondary)
                .monospacedDigit()
        }
        .accessibilityElement(children: .combine)
    }
}

/// A club: code, counts and medals, then one of its athletes with their latest meet, its highlights
/// (best athletes by event, age groups, seasons), or its meets (`renderClubPage`,
/// `worker/app/render.ts`).
struct ClubView: View {
    let t: AppText
    let id: String

    var body: some View {
        RemoteContent(t: t, key: id, load: { [id] client in try await client.club(id: id) }) { reply in
            ClubDetail(t: t, reply: reply)
        }
    }
}

private struct ClubDetail: View {
    let t: AppText
    let reply: ClubReply
    @State private var part: ClubPart = .athletes

    private enum ClubPart: Hashable {
        case athletes, highlights, meets
    }

    var body: some View {
        let club = reply.club
        List {
            Section {
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    Text(club.name)
                        .font(Theme.TypeScale.screenTitle)
                    Text(
                        verbatim:
                            "\(club.code) · \(club.athleteCount) \(t(.colAthletes).lowercased()) · \(club.meetCount) \(t(.colMeets).lowercased())"
                    )
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.onHeroSecondary)
                }
                .padding(.vertical, Theme.Space.s)
                .accessibilityElement(children: .combine)
                .heroRow()
                if let medals = reply.medals {
                    VStack(alignment: .leading, spacing: Theme.Space.xs) {
                        Text(t(.medals))
                            .font(Theme.TypeScale.rowTitle)
                        MedalTally(t: t, medals: medals)
                        Text(t(.medalsNote))
                            .font(Theme.TypeScale.note)
                            .foregroundStyle(Theme.Palette.textSecondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("club.medals")
                    .surfaceRow()
                }
                Picker(t(.resultsView), selection: $part) {
                    Text(t(.clubAthletes)).tag(ClubPart.athletes)
                    if reply.bestByApparatus != nil {
                        Text(t(.clubHighlights)).tag(ClubPart.highlights)
                    }
                    Text(t(.clubMeets)).tag(ClubPart.meets)
                }
                .pickerStyle(.segmented)
                .controlSize(.large)
                .accessibilityIdentifier("club.view")
                .surfaceRow()
            }
            switch part {
            case .athletes: athletes
            case .highlights: highlights
            case .meets: meets
            }
        }
        .themedList()
        .accessibilityIdentifier("club.list")
        .navigationTitle(club.code)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var athletes: some View {
        Section {
            ForEach(reply.athletes, id: \.id) { athlete in
                NavigationLink(value: Destination.athlete(id: athlete.id)) {
                    VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                        Text(athlete.name)
                            .font(Theme.TypeScale.rowTitle)
                        Text(t(.latestMeetLine, ["meet": athlete.latestMeet.name]))
                            .font(Theme.TypeScale.meta)
                        Text(t.dates(athlete.latestMeet.startDate, athlete.latestMeet.endDate))
                            .font(Theme.TypeScale.note)
                            .foregroundStyle(Theme.Palette.textSecondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                .accessibilityIdentifier("club.athlete")
            }
        } header: {
            SectionTitle(text: t(.clubAthletes))
        }
        .surfaceRow()
    }

    private var meets: some View {
        Section {
            ForEach(reply.meets, id: \.slug) { meet in
                NavigationLink(value: Destination.meet(slug: meet.slug)) {
                    VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                        Text(meet.name)
                            .font(Theme.TypeScale.rowTitle)
                        Text(meta(meet))
                            .font(Theme.TypeScale.meta)
                            .foregroundStyle(Theme.Palette.textSecondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                .accessibilityIdentifier("club.meet")
            }
        } header: {
            SectionTitle(text: t(.clubMeets))
        }
        .surfaceRow()
    }

    @ViewBuilder private var highlights: some View {
        bestInDiveTen
        ForEach(reply.bestByApparatus ?? [], id: \.apparatus) { board in
            Section {
                ForEach(board.athletes, id: \.id) { athlete in
                    NavigationLink(value: Destination.athlete(id: athlete.id)) {
                        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                            Text(athlete.name)
                                .font(Theme.TypeScale.rowTitle)
                            MedalTally(t: t, medals: athlete.medals)
                            if let best = athlete.best {
                                Text(bestLine(best))
                                    .font(Theme.TypeScale.meta)
                                    .foregroundStyle(Theme.Palette.textSecondary)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .accessibilityIdentifier("club.best")
                }
            } header: {
                SectionTitle(text: EventText.board(board.apparatus, lang: t.lang))
            } footer: {
                Text(t(.clubBestNote))
            }
            .surfaceRow()
        }
        if let ageGroups = reply.ageGroups, !ageGroups.isEmpty {
            Section {
                ForEach(ageGroups, id: \.ageGroup) { group in
                    LabeledContent(
                        group.ageGroup.count == 1 ? t(.clubAgeGroup, ["group": group.ageGroup]) : group.ageGroup,
                        value: athleteCount(group.athleteCount))
                }
            } header: {
                SectionTitle(text: t(.clubAgeGroups))
            }
            .surfaceRow()
        }
        if let seasons = reply.seasons, !seasons.isEmpty {
            Section {
                ForEach(seasons, id: \.season) { season in
                    VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                        Text(season.season)
                            .font(Theme.TypeScale.rowTitle)
                        Text(verbatim: "\(meetCount(season.meetCount)) · \(athleteCount(season.athleteCount))")
                            .font(Theme.TypeScale.meta)
                        MedalTally(t: t, medals: season.medals)
                    }
                    .accessibilityElement(children: .combine)
                }
            } header: {
                SectionTitle(text: t(.clubSeasons))
            }
            .surfaceRow()
        }
    }

    /// The club's best result in each list, one section per age group, in the reply's order.
    @ViewBuilder private var bestInDiveTen: some View {
        let groups = RankingGroup.of(reply.bestInDiveTen ?? [], t: t)
        ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
            Section {
                ForEach(Array(group.lists.enumerated()), id: \.offset) { _, list in
                    ForEach(Array(list.rows.enumerated()), id: \.offset) { _, row in
                        RankingRowLink(t: t, list: list, row: row, title: rankingLabel(list, t: t, withBoard: true))
                            .accessibilityIdentifier("club.bestInDiveTen")
                    }
                }
            } header: {
                VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                    if index == 0 {
                        SectionTitle(text: t(.bestInDiveTen))
                    }
                    SectionTitle(text: group.label)
                }
            } footer: {
                if index == groups.count - 1 {
                    Text(t(.bestInDiveTenNote))
                }
            }
            .surfaceRow()
        }
    }

    private func athleteCount(_ count: Int) -> String {
        count == 1 ? t(.athleteCountSingle) : t(.athleteCountPlural, ["count": "\(count)"])
    }

    private func meetCount(_ count: Int) -> String {
        count == 1 ? t(.meetCountSingle) : t(.meetCountPlural, ["count": "\(count)"])
    }

    /// "Meilleur total 364.10 · B · " and the meet's name.
    private func bestLine(_ best: ClubBestTotal) -> String {
        [
            t(.clubBestLine, ["total": t.points(best.total)]),
            EventText.cleanAgeGroup(best.ageGroup, lang: t.lang),
            best.meet.name,
        ]
        .filter { !$0.isEmpty }
        .joined(separator: " · ")
    }

    private func meta(_ meet: ClubMeet) -> String {
        let dates = t.dates(meet.startDate, meet.endDate)
        // A venue often names its city already.
        let city = meet.city.flatMap { city in meet.venue?.contains(city) == true ? nil : city }
        let place = [meet.venue, city].compactMap { $0 }.joined(separator: ", ")
        return place.isEmpty ? dates : "\(dates) · \(place)"
    }
}

/// The medals won as discs in their colours; a dash when there is none. VoiceOver hears
/// "Or 5, Argent 3".
private struct MedalTally: View {
    let t: AppText
    let medals: Medals
    @ScaledMetric(relativeTo: .subheadline) var badgeSize: CGFloat = 30

    var body: some View {
        let won = [
            (rank: 1, count: medals.gold, name: t(.medalGold)),
            (rank: 2, count: medals.silver, name: t(.medalSilver)),
            (rank: 3, count: medals.bronze, name: t(.medalBronze)),
        ]
        .filter { $0.count > 0 }
        HStack(spacing: Theme.Space.xs) {
            if won.isEmpty {
                Text(verbatim: "—")
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            ForEach(won, id: \.rank) { item in
                let medal = Theme.Palette.medal(item.rank)
                Text(verbatim: "\(item.count)")
                    .font(Theme.TypeScale.badge)
                    .foregroundStyle(Theme.Palette.onMedal)
                    .padding(.horizontal, Theme.Space.xs)
                    .frame(minWidth: badgeSize, minHeight: badgeSize)
                    .background(medal.fill, in: Capsule())
                    .overlay(Capsule().strokeBorder(medal.ring, lineWidth: 1.5))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: won.map { "\($0.name) \($0.count)" }.joined(separator: ", ")))
    }
}
