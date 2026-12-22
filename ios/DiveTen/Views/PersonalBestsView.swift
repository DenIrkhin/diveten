import DiveTenKit
import SwiftUI

/// A diver's Personal Bests (`renderPersonalBestsPage` in `worker/app/render.ts`): for all time or
/// one year and one board, the best total of each event and age group on the same number of dives,
/// then the best score of each dive. Each row opens the result it was set in.
struct PersonalBestsView: View {
    let t: AppText
    let id: String

    var body: some View {
        RemoteContent(
            t: t, key: "\(id)/personal-bests",
            load: { [id] client in try await client.personalBests(id: id) }
        ) { reply in
            PersonalBests(t: t, reply: reply)
        }
    }
}

private struct PersonalBests: View {
    let t: AppText
    let reply: PersonalBestsReply
    /// `nil`: all time.
    @State private var year: Int?
    /// `nil`: the period's first board.
    @State private var board: String?

    var body: some View {
        let period = reply.periods.first { $0.year == year } ?? reply.periods.first
        let boards = period?.boards ?? []
        let selected = board.flatMap { boards.contains($0) ? $0 : nil } ?? boards.first
        List {
            Section {
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    Text(t(.personalBests))
                        .font(Theme.TypeScale.screenTitle)
                    Text(reply.athlete.name)
                        .font(Theme.TypeScale.meta)
                        .foregroundStyle(Theme.Palette.onHeroSecondary)
                }
                .padding(.vertical, Theme.Space.s)
                .accessibilityElement(children: .combine)
                .heroRow()
                if reply.periods.count > 1 {
                    MenuPicker(title: t(.year), value: yearText(period?.year), selection: $year) {
                        ForEach(reply.periods, id: \.year) { period in
                            Text(yearText(period.year)).tag(period.year)
                        }
                    }
                    .accessibilityIdentifier("bests.year")
                    .surfaceRow()
                }
                if let selected {
                    Picker(t(.board), selection: Binding(get: { selected }, set: { board = $0 })) {
                        ForEach(boards, id: \.self) { board in
                            Text(EventText.board(board, lang: t.lang)).tag(board)
                        }
                    }
                    .pickerStyle(.segmented)
                    .controlSize(.large)
                    .accessibilityIdentifier("bests.board")
                    .surfaceRow()
                }
            }
            if let period, let selected {
                let totals = period.totals.filter { $0.board == selected }
                let dives = period.dives.filter { $0.board == selected }
                if !totals.isEmpty {
                    Section {
                        ForEach(Array(totals.enumerated()), id: \.offset) { _, best in
                            NavigationLink(value: place(best.result)) {
                                BestRow(
                                    name: EventText.bestLabel(best, lang: t.lang),
                                    meta: [
                                        best.result.meet.name,
                                        t.dates(best.result.meet.startDate, best.result.meet.endDate),
                                        best.city ?? "",
                                        t.diveCount(best.dives),
                                    ],
                                    points: t.points(best.result.entry.total),
                                    spokenPoints: "\(t(.colTotal)) \(t.points(best.result.entry.total))")
                            }
                            .accessibilityIdentifier("bests.total")
                        }
                    } header: {
                        SectionTitle(text: t(.bestTotals))
                    }
                    .surfaceRow()
                }
                if !dives.isEmpty {
                    Section {
                        ForEach(Array(dives.enumerated()), id: \.offset) { _, best in
                            NavigationLink(value: destination(best.result)) {
                                BestRow(
                                    name: [best.code, best.height.map(EventText.height) ?? ""]
                                        .filter { !$0.isEmpty }.joined(separator: " · "),
                                    meta: [
                                        best.result.meet.name,
                                        t.dates(best.result.meet.startDate, best.result.meet.endDate),
                                    ],
                                    points: t.points(best.points))
                            }
                            .accessibilityIdentifier("bests.dive")
                        }
                    } header: {
                        SectionTitle(text: t(.bestPerDive))
                    }
                    .surfaceRow()
                }
            } else {
                Section {
                    Text(t(.noPersonalBests))
                        .font(Theme.TypeScale.note)
                        .foregroundStyle(Theme.Palette.textSecondary)
                        .accessibilityIdentifier("bests.empty")
                }
                .surfaceRow()
            }
            Section {
                Text(t(.privacyNoticeAthlete))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            .surfaceRow()
        }
        .themedList()
        .accessibilityIdentifier("bests.list")
        .navigationTitle(t(.personalBests))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func yearText(_ year: Int?) -> String {
        year.map { String($0) } ?? t(.allTime)
    }

    private func destination(_ result: AthleteResult) -> Destination {
        .entry(slug: result.meet.slug, event: result.event.ordinal, entry: result.entry.ordinal)
    }

    /// A tap on a personal best total opens its places.
    private func place(_ result: AthleteResult) -> Destination {
        .place(
            athlete: reply.athlete.id, slug: result.meet.slug, event: result.event.ordinal,
            entry: result.entry.ordinal)
    }
}

/// The places of one personal best's total (`renderPlacePage` in `worker/app/render.ts`): in the
/// diver's club and in the age group, among results in DiveTen.
struct PlaceView: View {
    let t: AppText
    let athlete: String
    let slug: String
    let event: Int
    let entry: Int

    var body: some View {
        RemoteContent(
            t: t, key: "\(athlete)/places/\(slug)/\(event)/\(entry)",
            load: { [athlete, slug, event, entry] client in
                try await client.place(id: athlete, meet: slug, event: event, entry: entry)
            }
        ) { reply in
            Places(t: t, reply: reply)
        }
    }
}

private struct Places: View {
    let t: AppText
    let reply: PlaceReply

    var body: some View {
        let total = reply.total
        let result = total.result
        List {
            Section {
                VStack(alignment: .leading, spacing: Theme.Space.xs) {
                    Text(t(.placeTitle))
                        .font(Theme.TypeScale.screenTitle)
                    Text(reply.athlete.name)
                        .font(Theme.TypeScale.meta)
                        .foregroundStyle(Theme.Palette.onHeroSecondary)
                }
                .padding(.vertical, Theme.Space.s)
                .accessibilityElement(children: .combine)
                .heroRow()
                BestRow(
                    name: EventText.bestLabel(total, lang: t.lang),
                    meta: [
                        result.meet.name,
                        t.dates(result.meet.startDate, result.meet.endDate),
                        t.diveCount(total.dives),
                    ],
                    points: t.points(result.entry.total),
                    spokenPoints: "\(t(.colTotal)) \(t.points(result.entry.total))"
                )
                .surfaceRow()
            }
            Section {
                if let club = reply.club {
                    row(t(.placeClub, ["club": club.name]), place: club.place, of: club.of, tied: club.tied)
                        .accessibilityIdentifier("place.club")
                }
                row(t(.placeAgeGroup), place: reply.ageGroup.place, of: reply.ageGroup.of, tied: reply.ageGroup.tied)
                    .accessibilityIdentifier("place.ageGroup")
                Text(t(.placeScope))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
                NavigationLink(
                    value: Destination.entry(
                        slug: result.meet.slug, event: result.event.ordinal, entry: result.entry.ordinal)
                ) {
                    Text(t(.placeDives))
                }
                .accessibilityIdentifier("place.dives")
            }
            .surfaceRow()
            Section {
                Text(t(.privacyNoticeAthlete))
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            .surfaceRow()
        }
        .themedList()
        .accessibilityIdentifier("place.list")
        .navigationTitle(t(.placeTitle))
        .navigationBarTitleDisplayMode(.inline)
    }

    /// The label over its place, so both wrap at the large text sizes.
    private func row(_ label: String, place: Int, of: Int, tied: Bool) -> some View {
        let value = t(.placeValue, ["place": "\(place)", "of": "\(of)"])
        return VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            Text(label)
                .font(Theme.TypeScale.meta)
                .foregroundStyle(Theme.Palette.textSecondary)
            Text(tied ? "\(value) · \(t(.placeTied))" : value)
                .font(Theme.TypeScale.rowTitle)
        }
        .accessibilityElement(children: .combine)
    }
}

/// One best: its name in bold over the meet line in grey, the points on the right. At the
/// accessibility text sizes the points go on their own line. A ranking adds the rank in front.
struct BestRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var rank: (number: Int, spoken: String)? = nil
    let name: String
    let meta: [String]
    let points: String
    /// What VoiceOver reads for the points when the bare number is not enough: "Total 78.20".
    var spokenPoints: String? = nil

    var body: some View {
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Space.xs))
            : AnyLayout(HStackLayout(alignment: .center, spacing: Theme.Space.m))
        layout {
            if let rank {
                Text(verbatim: "\(rank.number)")
                    .font(Theme.TypeScale.points)
                    .foregroundStyle(Theme.Palette.textSecondary)
                    .accessibilityLabel(rank.spoken)
            }
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(name)
                    .font(Theme.TypeScale.rowTitle)
                Text(meta.filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.textSecondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(points)
                .font(Theme.TypeScale.points)
                .accessibilityLabel(Text(verbatim: spokenPoints ?? points))
        }
        .accessibilityElement(children: .combine)
    }
}
