import DiveTenKit
import SwiftUI

/// Picks the second diver of a comparison by name (`renderComparePickPage` in
/// `worker/app/render.ts`): 2 letters or more, the API's name search; offline, the diver list kept on
/// the device. VoiceOver says how many divers a search lists (`outcome`).
struct ComparePickView: View {
    @Environment(AppModel.self) private var model
    let t: AppText
    let id: String
    let name: String
    @State private var query = ""
    @State private var answer: (query: String, fetch: Fetch<AthleteSearchAnswer>) = ("", .loading)
    @State private var attempt = 0

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Text(t(.compareWith, ["name": name]))
                        .font(Theme.TypeScale.rowTitle)
                        .accessibilityHidden(true)
                    TextField(t(.searchPlaceholder), text: $query)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .submitLabel(.search)
                        .frame(minHeight: 44)
                        .accessibilityLabel(t(.compareWith, ["name": name]))
                        .accessibilityIdentifier("compare.search")
                }
            }
            .surfaceRow()
            Section {
                if AthleteSearch.canSearch(query) {
                    FetchRows(
                        t: t, fetch: answer.query == query ? answer.fetch : .loading,
                        retry: {
                            // Loading again, so that the same error is said again.
                            answer = ("", .loading)
                            attempt += 1
                        }
                    ) { found in
                        rows(found)
                    }
                } else {
                    Text(t(.searchHint))
                        .foregroundStyle(Theme.Palette.textSecondary)
                }
            }
            .surfaceRow()
        }
        .themedList()
        .navigationTitle(t(.compare))
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: outcome) { _, outcome in
            if let outcome { model.announce(outcome) }
        }
        .task(id: "\(query)|\(model.token ?? "")|\(model.province.rawValue)|\(attempt)") {
            let asked = query
            guard AthleteSearch.canSearch(asked) else { return }
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, let next = await model.fetch({ try await $0.searchAthletes(asked) })
            else { return }
            answer = (asked, next)
        }
    }

    /// What VoiceOver says about the divers listed: their number, the missing-list line or the load
    /// error. `nil` under 2 letters and while the field's answer loads.
    private var outcome: String? {
        guard AthleteSearch.canSearch(query), answer.query == query else { return nil }
        switch answer.fetch {
        case .loading: return nil
        case .failed(let error): return error == .signInNeeded ? nil : error.message(t.lang)
        case .loaded(let found, _):
            if found.offline == .noList { return t(.offlineSearchMissing) }
            return t.resultCount(found.reply.athletes.count { $0.id != id })
        }
    }

    @ViewBuilder
    private func rows(_ found: AthleteSearchAnswer) -> some View {
        let others = found.reply.athletes.filter { $0.id != id }
        if found.offline == .noList {
            Text(t(.offlineSearchMissing))
                .foregroundStyle(Theme.Palette.textSecondary)
        } else {
            if case .list(let generatedAt) = found.offline {
                Text(t(.offlineSearchNote, ["date": t.longDate(generatedAt)]))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            if others.isEmpty {
                Text(t(.noResults))
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            ForEach(others, id: \.id) { athlete in
                NavigationLink(value: Destination.compare(athlete: id, other: athlete.id)) {
                    Text(verbatim: athlete.club.map { "\(athlete.name) · \($0)" } ?? athlete.name)
                }
                .accessibilityIdentifier("compare.candidate")
            }
            if found.reply.hasMore {
                Text(t(.tooMany))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
        }
    }
}

/// Two divers side by side (`renderComparePage`): personal bests and season bests on the same event,
/// heights, age group and number of dives, medals by board, and the meets both dived in.
struct CompareView: View {
    let t: AppText
    let id: String
    let other: String

    var body: some View {
        RemoteContent(
            t: t, key: "\(id)/compare/\(other)",
            load: { [id, other] client in try await client.compare(id: id, with: other) }
        ) { reply in
            Comparison(t: t, reply: reply)
        }
    }
}

private struct Comparison: View {
    @Environment(\.stackPath) private var stackPath
    let t: AppText
    let reply: CompareReply

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    Text(t(.compare))
                        .font(Theme.TypeScale.screenTitle)
                    Text(reply.athletes.map(\.name).joined(separator: " · "))
                        .font(Theme.TypeScale.meta)
                        .foregroundStyle(Theme.Palette.onHeroSecondary)
                }
                .padding(.vertical, Theme.Space.s)
                .accessibilityElement(children: .combine)
                .heroRow()
            }
            Section {
                if reply.personalBests.isEmpty {
                    note(t(.noPersonalBests))
                } else {
                    note(t(.compareNote))
                    totalRows(reply.personalBests)
                }
            } header: {
                SectionTitle(text: t(.personalBests))
            }
            .surfaceRow()
            ForEach(reply.seasons, id: \.season) { season in
                Section {
                    totalRows(season.personalBests)
                } header: {
                    SectionTitle(text: "\(t(.seasonBests)) · \(t(.calendarSeason, ["season": season.season]))")
                }
                .surfaceRow()
            }
            Section {
                if reply.medals.isEmpty {
                    note(t(.noMedals))
                }
                ForEach(Array(reply.medals.enumerated()), id: \.offset) { _, medals in
                    SideBySide(title: medalTitle(medals)) {
                        ForEach(Array(zip(reply.athletes, medals.counts).enumerated()), id: \.offset) { _, side in
                            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                                diverName(side.0)
                                Text(
                                    t(
                                        .medalCounts,
                                        [
                                            "gold": "\(side.1.gold)", "silver": "\(side.1.silver)",
                                            "bronze": "\(side.1.bronze)",
                                        ]))
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            } header: {
                SectionTitle(text: t(.medals))
            }
            .surfaceRow()
            if reply.meets.isEmpty {
                Section {
                    note(t(.noSharedMeets))
                } header: {
                    SectionTitle(text: t(.sharedMeets))
                }
                .surfaceRow()
            }
            ForEach(Array(reply.meets.enumerated()), id: \.element.meet.slug) { index, shared in
                Section {
                    NavigationLink(value: Destination.meet(slug: shared.meet.slug)) {
                        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                            Text(shared.meet.name)
                                .font(Theme.TypeScale.rowTitle)
                            Text(t.dates(shared.meet.startDate, shared.meet.endDate))
                                .font(Theme.TypeScale.meta)
                                .foregroundStyle(Theme.Palette.textSecondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    ForEach(shared.events, id: \.event.ordinal) { event in
                        eventRow(shared.meet, event)
                    }
                } header: {
                    if index == 0 { SectionTitle(text: t(.sharedMeets)) }
                }
                .surfaceRow()
            }
            if let legend = RankLegend.line(sharedEntries.map { (rank: $0.rank, status: $0.status) }, t: t) {
                Section {
                    RankLegend(text: legend)
                }
                .surfaceRow()
            }
            Section {
                note(t(.privacyNoticeAthlete))
            }
            .surfaceRow()
        }
        .themedList()
        .accessibilityIdentifier("compare.list")
        .navigationTitle(t(.compare))
        .navigationBarTitleDisplayMode(.inline)
    }

    private var sharedEntries: [ResultEntry] {
        reply.meets.flatMap { $0.events.flatMap { $0.entries.flatMap { $0 } } }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(Theme.TypeScale.note)
            .foregroundStyle(Theme.Palette.textSecondary)
    }

    private func diverName(_ diver: AthleteRef) -> some View {
        Text(diver.name)
            .font(Theme.TypeScale.meta)
            .foregroundStyle(Theme.Palette.textSecondary)
    }

    private func medalTitle(_ medals: ComparedMedals) -> String {
        let board = EventText.board(medals.apparatus, lang: t.lang)
        return medals.mixed ? "\(board) · \(t.lang == .fr ? "Mixte" : "Mixed")" : board
    }

    private func totalRows(_ rows: [ComparedTotals]) -> some View {
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
            if let either = row.totals.compactMap({ $0 }).first {
                SideBySide(title: "\(EventText.bestLabel(either, lang: t.lang)) · \(t.diveCount(either.dives))") {
                    ForEach(Array(zip(reply.athletes, row.totals).enumerated()), id: \.offset) { _, side in
                        if let best = side.1 {
                            resultButton(best.result.meet, best.result.event.ordinal, best.result.entry) {
                                diverName(side.0)
                                TotalText(t: t, total: best.result.entry.total)
                                Text(
                                    "\(best.result.meet.name) · \(t.dates(best.result.meet.startDate, best.result.meet.endDate))"
                                )
                                .font(Theme.TypeScale.meta)
                                .foregroundStyle(Theme.Palette.textSecondary)
                            }
                            .accessibilityIdentifier("compare.total")
                        } else {
                            missing(side.0)
                        }
                    }
                }
            }
        }
    }

    private func eventRow(_ meet: MeetRef, _ event: ComparedEvent) -> some View {
        SideBySide(title: t.event(event.event)) {
            ForEach(Array(zip(reply.athletes, event.entries).enumerated()), id: \.offset) { _, side in
                if side.1.isEmpty {
                    missing(side.0)
                } else {
                    VStack(alignment: .leading, spacing: Theme.Space.s) {
                        ForEach(side.1, id: \.ordinal) { entry in
                            resultButton(meet, event.event.ordinal, entry) {
                                diverName(side.0)
                                RankAndTotal(t: t, rank: entry.rank, status: entry.status, total: entry.total)
                            }
                            .accessibilityIdentifier("compare.result")
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    /// One diver's value as a button: a result with dives opens them, one printed only in the final
    /// standings opens its event.
    private func resultButton<Value: View>(
        _ meet: MeetRef, _ event: Int, _ entry: ResultEntry, @ViewBuilder value: () -> Value
    ) -> some View {
        let destination: Destination =
            entry.hasDives == false
            ? .event(slug: meet.slug, event: event)
            : .entry(slug: meet.slug, event: event, entry: entry.ordinal)
        let shown = value()
        return Button {
            stackPath.wrappedValue.append(destination)
        } label: {
            VStack(alignment: .leading, spacing: Theme.Space.xxs) { shown }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.borderless)
        .foregroundStyle(Theme.Palette.textPrimary)
        .accessibilityElement(children: .combine)
    }

    /// A dash, read as "No result".
    private func missing(_ diver: AthleteRef) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            diverName(diver)
            Text(verbatim: "—")
                .foregroundStyle(Theme.Palette.textSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(diver.name), \(t(.noResult))"))
    }
}

/// A heading over the two divers' values: side by side, one under the other at the accessibility
/// text sizes.
private struct SideBySide<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Space.s))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Theme.Space.m))
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            Text(title)
                .font(Theme.TypeScale.rowTitle)
                .accessibilityAddTraits(.isHeader)
            layout { content }
        }
    }
}
