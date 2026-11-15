import DiveTenKit
import SwiftUI

/// Clubs: the clubs with a search box and a sort menu, using the web's rules (`ClubList`;
/// `worker/app/render.ts:411-502`). A row opens the club.
struct ClubsTab: View {
    let t: AppText

    var body: some View {
        NavigationStack {
            RemoteContent(t: t, load: { try await $0.clubs() }) { reply in
                ClubsList(t: t, clubs: reply.clubs)
            }
            .navigationTitle(t(.clubs))
            .destinations(t)
        }
    }
}

private struct ClubsList: View {
    private let t: AppText
    private let clubs: [ClubItem]
    @State private var query = ""
    @State private var sort: ClubSort = .code
    @State private var direction: SortDirection = ClubSort.code.defaultDirection

    init(t: AppText, clubs: [ClubItem]) {
        self.t = t
        self.clubs = clubs
    }

    var body: some View {
        let shown = ClubList.sort(
            ClubList.filter(clubs, query: query), by: sort, direction: direction, lang: t.lang)
        List {
            SearchField(
                prompt: t(.searchPlaceholder), text: $query, id: "clubs.search", clearLabel: t(.clearSearch))
            if shown.isEmpty {
                Text(t(.noClubs))
                    .foregroundStyle(.secondary)
            }
            ForEach(shown, id: \.id) { club in
                NavigationLink(value: Destination.club(id: club.id)) {
                    ClubRow(t: t, club: club)
                }
                .accessibilityIdentifier("clubs.row")
            }
        }
        .accessibilityIdentifier("clubs.list")
        .scrollDismissesKeyboard(.immediately)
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
private struct ClubRow: View {
    let t: AppText
    let club: ClubItem

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(club.code)
                .font(.headline)
            Text(club.name)
                .font(.subheadline)
            Text(verbatim: "\(t(.colAthletes)) \(club.athleteCount) · \(t(.colMeets)) \(club.meetCount)")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A club: code and counts, its athletes with their latest meet, and its meets
/// (`worker/app/render.ts:504-569`).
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

    var body: some View {
        let club = reply.club
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(club.name)
                        .font(.title2.bold())
                    Text(
                        verbatim:
                            "\(club.code) · \(club.athleteCount) \(t(.colAthletes).lowercased()) · \(club.meetCount) \(t(.colMeets).lowercased())"
                    )
                    .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
            Section(t(.clubAthletes)) {
                ForEach(reply.athletes, id: \.id) { athlete in
                    NavigationLink(value: Destination.athlete(id: athlete.id)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(athlete.name)
                                .font(.headline)
                            Text(t(.latestMeetLine, ["meet": athlete.latestMeet.name]))
                                .font(.subheadline)
                            Text(t.dates(athlete.latestMeet.startDate, athlete.latestMeet.endDate))
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .accessibilityIdentifier("club.athlete")
                }
            }
            Section(t(.clubMeets)) {
                ForEach(reply.meets, id: \.slug) { meet in
                    NavigationLink(value: Destination.meet(slug: meet.slug)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(meet.name)
                                .font(.headline)
                            Text(meta(meet))
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .accessibilityIdentifier("club.meet")
                }
            }
        }
        .accessibilityIdentifier("club.list")
        .navigationTitle(club.code)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func meta(_ meet: ClubMeet) -> String {
        let dates = t.dates(meet.startDate, meet.endDate)
        guard let venue = meet.venue else { return dates }
        return "\(dates) · \(venue)"
    }
}
