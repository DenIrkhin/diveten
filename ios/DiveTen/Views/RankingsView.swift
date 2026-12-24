import DiveTenKit
import SwiftUI

/// Classement de la saison (`renderSeasonRankingPage` in `worker/app/render.ts`): one season, age
/// group and board at a time, with a list per sex, number of dives and dive heights. A row opens the
/// result.
struct RankingsView: View {
    let t: AppText
    /// `nil`: the newest season.
    @State private var season: String?

    var body: some View {
        RemoteContent(
            t: t, key: "rankings/\(season ?? "")",
            load: { [season] client in try await client.rankings(season: season) }
        ) { reply in
            Rankings(t: t, reply: reply, season: $season)
        }
        .navigationTitle(t(.seasonRanking))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct Rankings: View {
    let t: AppText
    let reply: RankingsReply
    @Binding var season: String?
    /// `nil`: the season's first age group.
    @State private var group: String?
    /// `nil`: the age group's first board.
    @State private var board: String?

    var body: some View {
        let groups = RankingGroup.of(reply.lists, t: t)
        let selectedGroup = groups.first { $0.id == group } ?? groups.first
        let boards = EventText.boardOrder.compactMap { $0 }.filter { board in
            selectedGroup?.lists.contains { $0.apparatus == board } == true
        }
        let selectedBoard = board.flatMap { boards.contains($0) ? $0 : nil } ?? boards.first
        let lists = selectedGroup?.lists.filter { $0.apparatus == selectedBoard } ?? []
        List {
            Section {
                Text(t(.seasonRankingNote))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .surfaceRow()
                if let shown = reply.season, reply.seasons.count > 1 {
                    MenuPicker(
                        title: t(.colSeason), value: shown,
                        selection: Binding(get: { shown }, set: { season = $0 })
                    ) {
                        ForEach(reply.seasons, id: \.self) { season in
                            Text(season).tag(season)
                        }
                    }
                    .accessibilityIdentifier("rankings.season")
                    .surfaceRow()
                }
                if let selectedGroup {
                    MenuPicker(
                        title: t(.clubAgeGroups), value: selectedGroup.label,
                        selection: Binding(get: { selectedGroup.id }, set: { group = $0 })
                    ) {
                        ForEach(groups) { group in
                            Text(group.label).tag(group.id)
                        }
                    }
                    .accessibilityIdentifier("rankings.group")
                    .surfaceRow()
                }
                if let selectedBoard {
                    MenuPicker(
                        title: t(.board), value: EventText.board(selectedBoard, lang: t.lang),
                        selection: Binding(get: { selectedBoard }, set: { board = $0 })
                    ) {
                        ForEach(boards, id: \.self) { board in
                            Text(EventText.board(board, lang: t.lang)).tag(board)
                        }
                    }
                    .accessibilityIdentifier("rankings.board")
                    .surfaceRow()
                }
            }
            if lists.isEmpty {
                Text(t(.noRanking))
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .accessibilityIdentifier("rankings.empty")
                    .surfaceRow()
            }
            ForEach(Array(lists.enumerated()), id: \.offset) { _, list in
                Section {
                    ForEach(Array(list.rows.enumerated()), id: \.offset) { _, row in
                        RankingRowLink(t: t, list: list, row: row, title: nil)
                            .accessibilityIdentifier("rankings.row")
                    }
                } header: {
                    SectionTitle(text: rankingLabel(list, t: t, withBoard: false))
                }
                .surfaceRow()
            }
        }
        .themedList()
        .accessibilityIdentifier("rankings.list")
    }
}

/// The ranking lists of one age group.
struct RankingGroup: Identifiable {
    let id: String
    let label: String
    var lists: [RankingList]

    /// The lists by age group, each group and list in the reply's order.
    static func of(_ lists: [RankingList], t: AppText) -> [RankingGroup] {
        var groups: [RankingGroup] = []
        for list in lists {
            let id = EventText.cleanAgeGroup(list.ageGroup, lang: t.lang).lowercased()
            if let index = groups.firstIndex(where: { $0.id == id }) {
                groups[index].lists.append(list)
            } else {
                let label = EventText.cleanAgeGroup(list.ageGroup, lang: t.lang)
                groups.append(RankingGroup(id: id, label: label, lists: [list]))
            }
        }
        return groups
    }
}

/// What sets a list apart within its age group: board, sex, dive count and heights.
func rankingLabel(_ list: RankingList, t: AppText, withBoard: Bool) -> String {
    [
        withBoard ? EventText.board(list.apparatus, lang: t.lang) : "",
        // As the top result's booklet calls them ("Filles", "Femmes").
        EventText.sexWord(title: list.rows.first?.result.event.title ?? "", sex: list.sex, lang: t.lang),
        t.diveCount(list.dives),
        list.heights.map(EventText.height).joined(separator: ", "),
    ]
    .filter { !$0.isEmpty }
    .joined(separator: " · ")
}

/// One ranked athlete or pair. With a `title` (a club's best) the title leads and the names follow;
/// without one the rank and the names lead.
struct RankingRowLink: View {
    let t: AppText
    let list: RankingList
    let row: RankingRow
    let title: String?

    var body: some View {
        let result = row.result
        let names = row.athletes.map(\.name).joined(separator: " / ")
        NavigationLink(
            value: Destination.entry(slug: result.meet.slug, event: result.event.ordinal, entry: result.entry.ordinal)
        ) {
            BestRow(
                rank: title == nil ? (row.rank, "\(t(.scoreRank)) \(row.rank)") : nil,
                name: title ?? names,
                meta: [
                    title == nil ? "" : names,
                    title == nil ? (result.entry.club ?? "") : "",
                    result.meet.name,
                    t.dates(result.meet.startDate, result.meet.endDate),
                ],
                points: t.points(row.total),
                spokenPoints: "\(t(.colTotal)) \(t.points(row.total))")
        }
    }
}
