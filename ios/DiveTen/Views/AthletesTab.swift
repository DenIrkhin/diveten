import DiveTenKit
import SwiftUI

/// Athlètes (`worker/app/render.ts:892-956`): the followed divers, each with the first result of
/// their newest meet, then the name search, which needs 2 letters, shows 50 names at most and says
/// when there are more. Offline, the search reads the diver list kept on the device
/// (`AppModel.refreshDiverIndex`), as the web's does. A followed diver opens their page, whose first result is their newest: the
/// three-tap path of `docs/PLAN.md` M3.
struct AthletesTab: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    @State private var query = ""
    @State private var found: Fetch<AthleteSearchAnswer> = .loading
    @State private var followedAttempt = 0
    @State private var searchAttempt = 0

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
                }
                Section {
                    SearchField(
                        prompt: t(.searchLabel), text: $query, id: "athletes.search", clearLabel: t(.clearSearch))
                    if AthleteSearch.canSearch(query) {
                        FetchRows(t: t, fetch: found, retry: { searchAttempt += 1 }) { answer in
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
                                if answer.reply.athletes.isEmpty {
                                    Text(t(.noAthletes))
                                        .foregroundStyle(Theme.Palette.textSecondary)
                                }
                                ForEach(answer.reply.athletes, id: \.id) { athlete in
                                    NavigationLink(value: Destination.athlete(id: athlete.id)) {
                                        Text(verbatim: athlete.club.map { "\(athlete.name) · \($0)" } ?? athlete.name)
                                    }
                                    .accessibilityIdentifier("athletes.result")
                                }
                                if answer.reply.hasMore {
                                    Text(t(.tooMany))
                                        .font(Theme.TypeScale.note)
                                        .foregroundStyle(Theme.Palette.textSecondary)
                                }
                            }
                        }
                    } else {
                        Text(t(.searchHint))
                            .foregroundStyle(Theme.Palette.textSecondary)
                    }
                } header: {
                    SectionTitle(text: t(.searchLabel))
                }
                .surfaceRow()
            }
            .themedList()
            .accessibilityIdentifier("athletes.list")
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle(t(.athletes))
            .toolbarTitleDisplayMode(.inlineLarge)
            .destinations(t)
            .task(id: "\(model.follows.ids.joined(separator: ","))|\(model.token ?? "")|\(followedAttempt)") {
                await model.refreshFollowed()
            }
            .task(id: "\(query)|\(model.token ?? "")|\(searchAttempt)") {
                await search()
            }
        }
        .task(id: model.token ?? "") {
            await model.refreshDiverIndex()
        }
    }

    /// Searches once typing has paused for 0.3 s.
    private func search() async {
        let asked = query
        guard AthleteSearch.canSearch(asked) else { return }
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled, let next = await model.fetch({ try await $0.searchAthletes(asked) }) else {
            return
        }
        found = next
    }
}

/// A followed diver and the first result of their newest meet: the meet, the event (and the team
/// for a team event), the rank badge and the total.
private struct FollowedRow: View {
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
