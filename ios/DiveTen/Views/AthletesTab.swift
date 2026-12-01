import DiveTenKit
import SwiftUI

/// Athlètes (`worker/app/render.ts:982-1051`): the followed divers, each with the first result of their
/// newest meet; with none, the line that says how to follow one. A followed diver opens their page,
/// whose first result is their newest: the three-tap path of `docs/PLAN.md` M3. Names are searched in
/// Rechercher (`SearchTab`). Opening Athlètes also keeps the device's diver list fresh for offline name
/// search (`AppModel.refreshDiverIndex`).
struct AthletesTab: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    @State private var followedAttempt = 0

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            List {
                if !model.follows.ids.isEmpty && !model.followedShowsNone {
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
                } else {
                    Text(t(.noFollowed))
                        .foregroundStyle(Theme.Palette.textSecondary)
                        .accessibilityIdentifier("athletes.noFollowed")
                        .surfaceRow()
                }
            }
            .themedList()
            .accessibilityIdentifier("athletes.list")
            .navigationTitle(t(.athletes))
            .toolbarTitleDisplayMode(.inlineLarge)
            .destinations(t)
            .settingsButton(t)
            .task(id: "\(model.follows.ids.joined(separator: ","))|\(model.token ?? "")|\(followedAttempt)") {
                await model.refreshFollowed()
            }
        }
        .task(id: model.token ?? "") {
            await model.refreshDiverIndex()
        }
    }
}

/// A followed diver and the first result of their newest meet: the meet, the event (and the team
/// for a team event), the rank badge and the total.
struct FollowedRow: View {
    let t: AppText
    let item: FollowedResult

    var body: some View {
        let result = item.result
        HStack(alignment: .center, spacing: Theme.Space.m) {
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(item.athlete.name)
                    .font(Theme.TypeScale.rowTitle)
                Text(summary)
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            Spacer()
            RankText(t: t, rank: result.entry.rank, status: result.entry.status)
            Text(t.points(result.entry.total))
                .font(Theme.TypeScale.points)
        }
        .accessibilityElement(children: .combine)
    }

    private var summary: String {
        let result = item.result
        var parts = [result.meet.name, t.event(result.event)]
        if result.event.apparatus == "team", let club = result.entry.club { parts.append(club) }
        return parts.joined(separator: " · ")
    }
}
