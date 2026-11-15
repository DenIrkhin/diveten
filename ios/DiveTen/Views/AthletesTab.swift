import DiveTenKit
import SwiftUI

/// Athlètes (`worker/app/render.ts:892-956`): the followed divers, each with the first result of
/// their newest meet, then the name search, which needs 2 letters, shows 50 names at most and says
/// when there are more. A followed diver opens their page, whose first result is their newest: the
/// three-tap path of `docs/PLAN.md` M3.
struct AthletesTab: View {
    @Environment(AppModel.self) private var model
    private let t: AppText
    @State private var query = ""
    @State private var found: Fetch<AthleteSearchReply> = .loading
    @State private var followedAttempt = 0
    @State private var searchAttempt = 0

    init(t: AppText) {
        self.t = t
    }

    var body: some View {
        NavigationStack {
            List {
                if !model.follows.ids.isEmpty && !model.followedShowsNone {
                    Section(t(.following)) {
                        FetchRows(t: t, fetch: model.followed, retry: { followedAttempt += 1 }) { reply in
                            ForEach(model.shownFollowed(reply), id: \.athlete.id) { item in
                                NavigationLink(value: Destination.athlete(id: item.athlete.id)) {
                                    FollowedRow(t: t, item: item)
                                }
                                .accessibilityIdentifier("athletes.followed")
                            }
                        }
                    }
                }
                Section(t(.searchLabel)) {
                    SearchField(
                        prompt: t(.searchLabel), text: $query, id: "athletes.search", clearLabel: t(.clearSearch))
                    if AthleteSearch.canSearch(query) {
                        FetchRows(t: t, fetch: found, retry: { searchAttempt += 1 }) { reply in
                            if reply.athletes.isEmpty {
                                Text(t(.noAthletes))
                                    .foregroundStyle(.secondary)
                            }
                            ForEach(reply.athletes, id: \.id) { athlete in
                                NavigationLink(value: Destination.athlete(id: athlete.id)) {
                                    Text(athlete.name)
                                }
                                .accessibilityIdentifier("athletes.result")
                            }
                            if reply.hasMore {
                                Text(t(.tooMany))
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    } else {
                        Text(t(.searchHint))
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .accessibilityIdentifier("athletes.list")
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle(t(.athletes))
            .destinations(t)
            .task(id: "\(model.follows.ids.joined(separator: ","))|\(model.token ?? "")|\(followedAttempt)") {
                await model.refreshFollowed()
            }
            .task(id: "\(query)|\(model.token ?? "")|\(searchAttempt)") {
                await search()
            }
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
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.athlete.name)
                    .font(.headline)
                Text(summary)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            RankText(t: t, rank: result.entry.rank, status: result.entry.status)
            Text(t.points(result.entry.total))
                .monospacedDigit()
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
