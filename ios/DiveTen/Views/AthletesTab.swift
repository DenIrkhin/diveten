import DiveTenKit
import SwiftUI

/// Athlètes (`worker/app/render.ts:982-1051`): the followed divers, each with the first result of their
/// newest meet, then the followed clubs; with none of either, a screen with the sentence on how to
/// follow a diver and a Rechercher button that opens Rechercher's field. A pull down or a return to the app reloads the followed divers. A
/// followed diver opens their page, whose first result is their newest: the three-tap path of
/// `docs/PLAN.md` M3. Names are searched in Rechercher (`SearchTab`). Opening Athlètes also keeps the
/// device's diver list fresh for offline name search (`AppModel.refreshDiverIndex`).
struct AthletesTab: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    private let openSearch: () -> Void
    @State private var followedAttempt = 0

    init(t: AppText, openSearch: @escaping () -> Void) {
        self.t = t
        self.openSearch = openSearch
    }

    var body: some View {
        let showsFollowed = !model.follows.ids.isEmpty && !model.followedShowsNone
        DestinationStack {
            List {
                if showsFollowed {
                    Section {
                        FetchRows(t: t, fetch: model.followed, retry: { followedAttempt += 1 }) { reply in
                            ForEach(model.shownFollowed(reply), id: \.athlete.id) { item in
                                NavigationLink(value: Destination.athlete(id: item.athlete.id)) {
                                    FollowedRow(t: t, item: item)
                                }
                                .accessibilityIdentifier("athletes.followed")
                            }
                        }
                    } header: {
                        SectionTitle(text: t(.following))
                    }
                    .surfaceRow()
                }
                FollowedClubsSection(t: t, rowIdentifier: "athletes.followedClub") { followedAttempt += 1 }
            }
            .themedList()
            .accessibilityIdentifier("athletes.list")
            .refreshable { await model.refreshFollowed(keepingLoaded: true) }
            .overlay {
                if !showsFollowed && !model.showsFollowedClubs {
                    ContentUnavailableView {
                        Label {
                            EmptyView()
                        } icon: {
                            Image(systemName: "person.2")
                                .accessibilityHidden(true)
                        }
                    } description: {
                        Text(t(.noFollowed))
                            .accessibilityIdentifier("athletes.noFollowed")
                    } actions: {
                        Button(action: openSearch) {
                            Text(t(.search))
                                .foregroundStyle(Theme.Palette.onFill)
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                        .accessibilityIdentifier("athletes.openSearch")
                    }
                    .accessibilityElement(children: .contain)
                }
            }
            .navigationTitle(t(.athletes))
            .toolbarTitleDisplayMode(.inlineLarge)
            .destinations(t)
            .settingsButton(t)
            .reloadOnReturn { await model.refreshFollowed(keepingLoaded: true) }
            .task(id: "\(model.followsStamp)|\(model.token ?? "")|\(followedAttempt)") {
                await model.refreshFollowed()
            }
        }
        .task(id: model.token ?? "") {
            await model.refreshDiverIndex()
        }
    }
}

/// The followed clubs, newest follow first, as the Clubs tab shows a club; nothing with none. A row
/// opens the club.
struct FollowedClubsSection: View {
    @Environment(AppModel.self) private var model
    let t: AppText
    let rowIdentifier: String
    let retry: () -> Void

    var body: some View {
        if model.showsFollowedClubs {
            Section {
                FetchRows(t: t, fetch: model.clubList, retry: retry) { reply in
                    ForEach(model.shownClubs(reply), id: \.id) { club in
                        NavigationLink(value: Destination.club(id: club.id)) {
                            ClubRow(t: t, club: club)
                        }
                        .accessibilityIdentifier(rowIdentifier)
                    }
                }
            } header: {
                SectionTitle(text: t(.followedClubs))
            }
            .surfaceRow()
        }
    }
}

/// A followed diver and the first result of their newest meet: the meet, the event (and the team
/// for a team event), the rank badge and the total. At the accessibility text sizes the rank and
/// total go on the line under the name and the meet, as in the other rows, so a long name wraps
/// instead of being cut.
struct FollowedRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let t: AppText
    let item: FollowedResult

    var body: some View {
        layout
            .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var layout: some View {
        let entry = item.result.entry
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                names
                RankAndTotal(t: t, rank: entry.rank, status: entry.status, total: entry.total)
            }
        } else {
            HStack(alignment: .center, spacing: Theme.Space.m) {
                names
                Spacer()
                RankText(t: t, rank: entry.rank, status: entry.status)
                Text(t.points(entry.total))
                    .font(Theme.TypeScale.points)
            }
        }
    }

    /// The diver's name, then the meet and the event.
    private var names: some View {
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            Text(item.athlete.name)
                .font(Theme.TypeScale.rowTitle)
            Text(summary)
                .font(Theme.TypeScale.meta)
                .foregroundStyle(Theme.Palette.textSecondary)
        }
    }

    private var summary: String {
        let result = item.result
        var parts = [result.meet.name, t.event(result.event)]
        if result.event.apparatus == "team", let club = result.entry.club { parts.append(club) }
        return parts.joined(separator: " · ")
    }
}
